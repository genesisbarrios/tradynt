import { randomUUID, createHash } from "node:crypto";
import { Client } from "@hiero-ledger/sdk";
import { HEDERA_MAINNET_DATA, HEDERA_TESTNET } from "@tradynt/shared";
import { getMainnetCandles } from "@tradynt/market-data";
import { analyzeMomentum, type MomentumSnapshot } from "@tradynt/strategy";
import { DEFAULT_RISK_CONFIG, evaluateRisk, type RiskConfig, type RiskResult } from "@tradynt/risk";
import { analyzeMomentumWithLlm, type Analyst, type MomentumAnalysis } from "@tradynt/llm";
import {
  buildHbarToTokenSwap, buildTokenAllowance, buildTokenToHbarSwap, getHbarUsd, getHederaBalances, getTokenAllowance,
  isTokenAssociated, minOut, quoteExactInput, SAUCER_TESTNET, type UnsignedHederaTx,
} from "@tradynt/execution";
import { hashPayload } from "@tradynt/audit";
import type { ProposalRecord, Store } from "./store";

export const MOMENTUM_AGENT = { id: "momentum", ens: "momentum.tradynt.eth" } as const;

export const MOMENTUM_RISK_CONFIG: RiskConfig = {
  ...DEFAULT_RISK_CONFIG,
  allowlist: { "hedera-testnet": [HEDERA_TESTNET.tokens.SAUCE.id] },
};

export type MomentumTickResult = {
  decisionId: string;
  snapshot: MomentumSnapshot | null;
  analysis: MomentumAnalysis | null;
  analysisError: string | null;
  action: "BUY" | "SELL" | "HOLD";
  risk: RiskResult | null;
  proposal: ProposalRecord | null;
  notes: string[];
};

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

/**
 * Largest size the allocation check will accept: one cent under the cap. Sizing exactly at the cap
 * fails the (strict) risk check on floating-point rounding.
 */
export const allocationCapUsd = (pct: number, valueUsd: number) => Math.max(0, Math.floor((pct / 100) * valueUsd * 100 - 1) / 100);

/** Hedera proposals carry an ordered list of unsigned transactions; the wallet signs them in order. */
export type HederaStep = { description: string; transactionId: string; bytes: string /* base64 */ };
const step = (description: string, u: UnsignedHederaTx): HederaStep =>
  ({ description, transactionId: u.transactionId, bytes: Buffer.from(u.bytes).toString("base64") });

/**
 * One cycle of the Momentum Trader. Never signs anything: a passing trade becomes an
 * unsigned HashPack-ready transaction stored as a proposal for the user to approve.
 */
export async function tickMomentum(ctx: {
  store: Store;
  analyst: Analyst | null; // null = no LLM configured -> no trades (confidence check fails closed)
  userAccountId: string;
  riskConfig?: RiskConfig;
  slippageBps?: number;
  now?: () => number;
}): Promise<MomentumTickResult> {
  const now = ctx.now ?? (() => Math.floor(Date.now() / 1000));
  const cfg = ctx.riskConfig ?? MOMENTUM_RISK_CONFIG;
  const notes: string[] = [];
  const decisionId = randomUUID();

  // 1. Market data and rule signal
  const series = await getMainnetCandles(HEDERA_MAINNET_DATA.tokens.SAUCE.id, "HOUR", 6 * 86400);
  const snapshot = analyzeMomentum(series.candles);
  const inputs = { pair: "SAUCE/HBAR", fetchedAt: series.fetchedAt, lastCandleTs: series.lastCandleTs, liquidityUsd: series.liquidityUsd, snapshot };
  const inputsHash = hashPayload(inputs); // canonical JSON: survives the jsonb round trip for replay

  // 2. LLM interpretation (can only lower conviction)
  let analysis: MomentumAnalysis | null = null;
  let analysisError: string | null = null;
  let model: string | null = null;
  if (snapshot && ctx.analyst && snapshot.signal !== "HOLD") {
    const r = await analyzeMomentumWithLlm(ctx.analyst, {
      pair: "SAUCE/HBAR", snapshot: snapshot as unknown as Record<string, unknown>,
      recentCloses: series.candles.slice(-24).map((c) => c.close), liquidityUsd: series.liquidityUsd, dataAgeSec: now() - series.fetchedAt,
    });
    model = r.model;
    if (r.ok) analysis = r.value; else analysisError = `${r.reason}: ${r.detail}`;
  } else if (!ctx.analyst) {
    notes.push("No LLM configured; trades are blocked by the confidence check.");
  }
  const action: "BUY" | "SELL" | "HOLD" = !snapshot ? "HOLD" : analysis ? analysis.recommendation : snapshot.signal === "HOLD" ? "HOLD" : ctx.analyst ? "HOLD" : snapshot.signal;

  await ctx.store.saveDecision({
    id: decisionId, agentId: MOMENTUM_AGENT.id, action, confidence: analysis?.confidence ?? null, subject: "SAUCE/HBAR",
    inputs, inputsHash, analysis, model, createdAt: now(),
  });

  if (action === "HOLD") {
    return { decisionId, snapshot, analysis, analysisError, action, risk: null, proposal: null, notes };
  }
  const build = action === "SELL" ? buildMomentumSellProposal : buildMomentumBuyProposal;
  const built = await build({
    store: ctx.store, decisionId, userAccountId: ctx.userAccountId, snapshot: snapshot!, confidence: analysis?.confidence ?? Number.NaN,
    signalFetchedAt: series.fetchedAt, liquidityUsd: series.liquidityUsd, cfg, slippageBps: ctx.slippageBps ?? 50, now,
  });
  notes.push(...built.notes);
  return { decisionId, snapshot, analysis, analysisError, action, risk: built.risk, proposal: built.proposal, notes };
}

/** Steps 3-6 of a BUY: size from live balance, quote, risk-check, build the unsigned swap. */
export async function buildMomentumBuyProposal(p: {
  store: Store; decisionId: string; userAccountId: string; snapshot: MomentumSnapshot; confidence: number;
  signalFetchedAt: number; liquidityUsd: number; cfg: RiskConfig; slippageBps: number; now: () => number;
}): Promise<{ risk: RiskResult | null; proposal: ProposalRecord | null; notes: string[] }> {
  const { store, decisionId, cfg, now, slippageBps } = p;
  const notes: string[] = [];
  const ctx = { userAccountId: p.userAccountId };
  const snapshot = p.snapshot;
  const series = { fetchedAt: p.signalFetchedAt, liquidityUsd: p.liquidityUsd };
  // 3. Size the BUY from the user's live testnet balance
  const [bal, hbarUsd] = await Promise.all([getHederaBalances(ctx.userAccountId), getHbarUsd()]);
  const hbar = Number(bal.hbarTinybar) / 1e8;
  const sauceHeld = Number(bal.tokens[HEDERA_TESTNET.tokens.SAUCE.id] ?? 0n) / 1e6;
  const sauceHbar = snapshot!.price; // HBAR per SAUCE (mainnet reference)
  const valueUsd = (hbar + sauceHeld * sauceHbar) * hbarUsd;
  const exposureUsd = sauceHeld * sauceHbar * hbarUsd;
  const reserveHbar = 5; // keep HBAR for fees
  const sizeUsd = Math.min(allocationCapUsd(cfg.maxTradeAllocationPct, valueUsd), Math.max(0, (hbar - reserveHbar) * hbarUsd));
  const amountInTinybar = BigInt(Math.floor((sizeUsd / hbarUsd) * 1e8));
  if (amountInTinybar <= 0n) {
    notes.push("Not enough HBAR to size a trade.");
    return { risk: null, proposal: null, notes };
  }

  // 4. Executable testnet quote
  const q = await quoteExactInput(SAUCER_TESTNET.whbarToken, HEDERA_TESTNET.tokens.SAUCE.id, 3000, amountInTinybar);
  // Price impact vs a tiny reference quote from the same pool.
  const ref = await quoteExactInput(SAUCER_TESTNET.whbarToken, HEDERA_TESTNET.tokens.SAUCE.id, 3000, 1_000_000n); // 0.01 HBAR
  const refRate = Number(ref.amountOut) / 1_000_000;
  const rate = Number(q.amountOut) / Number(amountInTinybar);
  const priceImpactPct = refRate > 0 ? Math.max(0, ((refRate - rate) / refRate) * 100) : 100;

  // 5. Deterministic risk check (final say)
  const portfolio = await store.portfolioState(MOMENTUM_AGENT.id, { valueUsd, exposureUsd });
  const risk = evaluateRisk({
    agentId: MOMENTUM_AGENT.id, chain: "hedera-testnet", asset: HEDERA_TESTNET.tokens.SAUCE.id, side: "BUY",
    sizeUsd, slippagePct: slippageBps / 100, priceImpactPct, liquidityUsd: series.liquidityUsd,
    confidence: p.confidence, dataTimestamp: series.fetchedAt, quoteTimestamp: q.quotedAt,
    requiredBalance: Number(amountInTinybar) / 1e8 + reserveHbar, availableBalance: hbar, increasesExposure: true,
  }, portfolio, cfg, { now: now(), killSwitch: await store.killSwitchActive() });
  await store.saveRisk({ decisionId, phase: "propose", pass: risk.pass, checks: risk.checks, config: cfg, createdAt: now() });
  if (!risk.pass) return { risk, proposal: null, notes };

  if (!(await isTokenAssociated(ctx.userAccountId, HEDERA_TESTNET.tokens.SAUCE.id))) {
    notes.push("Your account must associate SAUCE before it can receive it (one-time, signed in HashPack).");
  }
  if (!bal.evmAddress) throw new Error("User account has no EVM address on the mirror node");

  // 6. Unsigned transaction -> proposal
  const client = Client.forTestnet();
  const unsigned = buildHbarToTokenSwap({
    client, payerAccountId: ctx.userAccountId, recipientEvmAddress: bal.evmAddress,
    tokenOut: HEDERA_TESTNET.tokens.SAUCE.id, fee: 3000, amountInTinybar, amountOutMinimum: minOut(q.amountOut, slippageBps),
    deadlineSec: now() + 180,
  });
  client.close();
  const txPayload = JSON.stringify([step(`Swap ${Number(amountInTinybar) / 1e8} HBAR for SAUCE`, unsigned)]);
  const proposal: ProposalRecord = {
    id: randomUUID(), decisionId, agentId: MOMENTUM_AGENT.id, chain: "hedera-testnet", venue: "saucerswap-v2",
    summary: { ...unsigned.summary, side: "BUY", asset: HEDERA_TESTNET.tokens.SAUCE.id, sizeUsd: sizeUsd.toFixed(2), expectedOut: `${Number(q.amountOut) / 1e6} SAUCE`, priceImpact: `${priceImpactPct.toFixed(3)}%`, steps: "1" },
    txPayload, payloadHash: sha256(txPayload),
    quote: { amountIn: amountInTinybar.toString(), amountOut: q.amountOut.toString(), fee: q.fee }, quotedAt: q.quotedAt,
    status: "pending_approval", expiresAt: now() + 120, createdAt: now(),
  };
  await store.saveProposal(proposal);
  return { risk, proposal, notes };
}

/** SELL: exit up to the allocation cap of the SAUCE position back to HBAR. Two steps if an allowance is needed. */
export async function buildMomentumSellProposal(p: {
  store: Store; decisionId: string; userAccountId: string; snapshot: MomentumSnapshot; confidence: number;
  signalFetchedAt: number; liquidityUsd: number; cfg: RiskConfig; slippageBps: number; now: () => number;
}): Promise<{ risk: RiskResult | null; proposal: ProposalRecord | null; notes: string[] }> {
  const { store, decisionId, cfg, now, slippageBps, userAccountId } = p;
  const notes: string[] = [];
  const SAUCE = HEDERA_TESTNET.tokens.SAUCE.id;
  const [bal, hbarUsd] = await Promise.all([getHederaBalances(userAccountId), getHbarUsd()]);
  const hbar = Number(bal.hbarTinybar) / 1e8;
  const heldBase = bal.tokens[SAUCE] ?? 0n;
  const sauceUsd = p.snapshot.price * hbarUsd;
  const valueUsd = (hbar + (Number(heldBase) / 1e6) * p.snapshot.price) * hbarUsd;
  const exposureUsd = (Number(heldBase) / 1e6) * sauceUsd;
  if (heldBase <= 0n) {
    notes.push("SELL signal, but the account holds no SAUCE.");
    return { risk: null, proposal: null, notes };
  }
  const sizeUsd = Math.min(exposureUsd, allocationCapUsd(cfg.maxTradeAllocationPct, valueUsd));
  let amountIn = BigInt(Math.floor((sizeUsd / sauceUsd) * 1e6));
  if (amountIn > heldBase) amountIn = heldBase;

  const q = await quoteExactInput(SAUCE, SAUCER_TESTNET.whbarToken, 3000, amountIn);
  const ref = await quoteExactInput(SAUCE, SAUCER_TESTNET.whbarToken, 3000, 10_000n); // 0.01 SAUCE
  const refRate = Number(ref.amountOut) / 10_000;
  const rate = Number(q.amountOut) / Number(amountIn);
  const priceImpactPct = refRate > 0 ? Math.max(0, ((refRate - rate) / refRate) * 100) : 100;

  const portfolio = await store.portfolioState(MOMENTUM_AGENT.id, { valueUsd, exposureUsd });
  const risk = evaluateRisk({
    agentId: MOMENTUM_AGENT.id, chain: "hedera-testnet", asset: SAUCE, side: "SELL",
    sizeUsd, slippagePct: slippageBps / 100, priceImpactPct, liquidityUsd: p.liquidityUsd,
    confidence: p.confidence, dataTimestamp: p.signalFetchedAt, quoteTimestamp: q.quotedAt,
    requiredBalance: Number(amountIn) / 1e6, availableBalance: Number(heldBase) / 1e6, increasesExposure: false,
  }, portfolio, cfg, { now: now(), killSwitch: await store.killSwitchActive() });
  await store.saveRisk({ decisionId, phase: "propose", pass: risk.pass, checks: risk.checks, config: cfg, createdAt: now() });
  if (!risk.pass) return { risk, proposal: null, notes };
  if (!bal.evmAddress) throw new Error("User account has no EVM address on the mirror node");

  const client = Client.forTestnet();
  const steps: HederaStep[] = [];
  const allowance = await getTokenAllowance(userAccountId, SAUCE, SAUCER_TESTNET.router);
  if (allowance < amountIn) {
    steps.push(step(`Allow SaucerSwap to use ${Number(amountIn) / 1e6} SAUCE`, buildTokenAllowance({ client, ownerAccountId: userAccountId, token: SAUCE, amount: amountIn })));
  }
  const minHbar = minOut(q.amountOut, slippageBps);
  const unsigned = buildTokenToHbarSwap({
    client, payerAccountId: userAccountId, recipientEvmAddress: bal.evmAddress, tokenIn: SAUCE, fee: 3000,
    amountIn, amountOutMinimumTinybar: minHbar, deadlineSec: now() + 180,
  });
  steps.push(step(`Swap ${Number(amountIn) / 1e6} SAUCE for HBAR`, unsigned));
  client.close();

  const txPayload = JSON.stringify(steps);
  const proposal: ProposalRecord = {
    id: randomUUID(), decisionId, agentId: MOMENTUM_AGENT.id, chain: "hedera-testnet", venue: "saucerswap-v2",
    summary: {
      ...unsigned.summary, side: "SELL", asset: SAUCE, sizeUsd: sizeUsd.toFixed(2), pay: `${Number(amountIn) / 1e6} SAUCE`,
      expectedOut: `${Number(q.amountOut) / 1e8} HBAR`, priceImpact: `${priceImpactPct.toFixed(3)}%`, steps: String(steps.length),
    },
    txPayload, payloadHash: sha256(txPayload),
    quote: { amountIn: amountIn.toString(), amountOut: q.amountOut.toString(), fee: q.fee }, quotedAt: q.quotedAt,
    status: "pending_approval", expiresAt: now() + 120, createdAt: now(),
  };
  await store.saveProposal(proposal);
  return { risk, proposal, notes };
}
