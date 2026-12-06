import { randomUUID, createHash } from "node:crypto";
import type { Address, PublicClient } from "viem";
import { fetchNews, getMarket, type NewsItem } from "@tradynt/market-data";
import { decidePrediction, poolYesPrice, DEFAULT_PREDICTION_POLICY, type PredictionPolicy } from "@tradynt/strategy";
import { DEFAULT_RISK_CONFIG, evaluateRisk, type RiskConfig, type RiskResult } from "@tradynt/risk";
import { estimateEvent, matchHeadlineToMarkets, type Analyst, type EventAnalysis } from "@tradynt/llm";
import {
  BINARY_MARKET_ABI, buildMarketBuy, collateralOf, buildUsdcApprove, listMarkets, quoteMarketBuy, usdcState,
  type OnchainMarket, type UniswapApi, type UnsignedEvmCall,
} from "@tradynt/execution";
import { hashPayload } from "@tradynt/audit";
import type { ProposalRecord, Store } from "./store";
import { allocationCapUsd } from "./momentum";
import { proposeCollateralSwap, type CollateralResult } from "./collateral";

export const NEWS_AGENT = { id: "news", ens: "news.tradynt.eth" } as const;

// Prediction pools are small, so price impact is naturally higher than on a DEX; the edge
// calculation already prices it in. News is "fresh" for 6 hours.
export const NEWS_RISK_CONFIG: RiskConfig = {
  ...DEFAULT_RISK_CONFIG,
  minConfidence: 70,
  maxPriceImpactPct: 3,
  maxSlippagePct: 1,
  maxDataAgeSec: 6 * 3600,
  minLiquidityUsd: 100,
};

export type NewsEstimate = {
  decisionId: string;
  headline: NewsItem;
  market: OnchainMarket;
  referenceYes: number | null;
  analysis: EventAnalysis | null;
  analysisError: string | null;
  action: "BUY_YES" | "BUY_NO" | "HOLD";
  reasons: string[];
  risk: RiskResult | null;
  proposal: ProposalRecord | null;
};

export type NewsTickResult = { headlinesConsidered: number; llmCalls: number; estimates: NewsEstimate[]; notes: string[]; collateral?: CollateralResult | null };

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const iso = (sec: number) => new Date(sec * 1000).toISOString();

/**
 * One cycle of the News Trader. Claude is only called for new tier-1/2 headlines, and only
 * estimates markets it judged directly affected. Sizing and the trade decision are deterministic,
 * the risk engine has the final say, and output is unsigned calls for the user's wallet.
 */
export async function tickNews(ctx: {
  store: Store;
  analyst: Analyst | null;
  client: PublicClient;
  marketAddress: Address;
  userAddress: Address;
  riskConfig?: RiskConfig;
  policy?: PredictionPolicy;
  maxHeadlines?: number;
  minRelevance?: number;
  slippageBps?: number;
  /** Uniswap API client; when set, low USDC collateral triggers an ETH -> USDC swap proposal. */
  uniswap?: UniswapApi | null;
  collateral?: { amountInWei: bigint; minUsdc: number };
  now?: () => number;
}): Promise<NewsTickResult> {
  const now = ctx.now ?? (() => Math.floor(Date.now() / 1000));
  const baseCfg = ctx.riskConfig ?? NEWS_RISK_CONFIG;
  const notes: string[] = [];
  const estimates: NewsEstimate[] = [];
  let llmCalls = 0;

  let collateral: CollateralResult | null = null;
  if (ctx.uniswap) {
    try {
      collateral = await proposeCollateralSwap({
        store: ctx.store, client: ctx.client, uniswap: ctx.uniswap, agentId: NEWS_AGENT.id, userAddress: ctx.userAddress,
        usdc: await collateralOf(ctx.client, ctx.marketAddress),
        amountInWei: ctx.collateral?.amountInWei ?? 10_000_000_000_000_000n, minUsdc: ctx.collateral?.minUsdc ?? 5, now,
      });
    } catch (e) {
      notes.push(`Collateral swap failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (!ctx.analyst) {
    return { headlinesConsidered: 0, llmCalls, estimates, collateral, notes: [...notes, "No LLM configured; the News Trader needs Claude to read headlines."] };
  }

  // Only Tradynt's own open markets are tradable; each mirrors a Polymarket question.
  const open = (await listMarkets(ctx.client, ctx.marketAddress)).filter((m) => m.outcome === "Unresolved" && m.closesAt > now());
  if (open.length === 0) return { headlinesConsidered: 0, llmCalls, estimates, collateral, notes: [...notes, "No open Tradynt markets."] };
  const cfg: RiskConfig = { ...baseCfg, allowlist: { ...baseCfg.allowlist, sepolia: open.map((m) => `${ctx.marketAddress}:${m.id}`) } };

  const refs = new Map<number, number | null>();
  await Promise.all(open.map(async (m) => {
    try { refs.set(m.id, (await getMarket(m.referenceId)).yesPrice); } catch { refs.set(m.id, null); }
  }));

  // New, credible headlines only.
  const feed = await fetchNews({ maxAgeSec: cfg.maxDataAgeSec });
  for (const e of feed.errors) notes.push(`Feed ${e.source} failed: ${e.error}`);
  const fresh: NewsItem[] = [];
  for (const item of feed.items.filter((i) => i.tier <= 2).sort((a, b) => b.publishedAt - a.publishedAt)) {
    if (fresh.length >= (ctx.maxHeadlines ?? 5)) break;
    if (!(await ctx.store.hasSeen(`news:${item.url}`))) fresh.push(item);
  }

  const marketsForLlm = open.map((m) => ({ market_id: String(m.id), question: m.question, yes_price: poolYesPrice(m), ends: iso(m.closesAt) }));
  const estimatedThisTick = new Set<number>();

  for (const h of fresh) {
    await ctx.store.markSeen(`news:${h.url}`);
    llmCalls++;
    const match = await matchHeadlineToMarkets(ctx.analyst, {
      headline: { title: h.title, source: h.source, publishedAt: iso(h.publishedAt), summary: h.summary },
      markets: marketsForLlm,
    });
    if (!match.ok) { notes.push(`Match failed for "${h.title}": ${match.reason}`); continue; }

    for (const mm of match.value.matches.filter((x) => x.relevance >= (ctx.minRelevance ?? 70))) {
      const market = open.find((m) => String(m.id) === mm.market_id);
      if (!market || estimatedThisTick.has(market.id)) continue;
      estimatedThisTick.add(market.id);
      llmCalls++;
      estimates.push(await estimateAndPropose({ ...ctx, cfg, now, headline: h, market, openMarkets: open, referenceYes: refs.get(market.id) ?? null }));
    }
  }
  return { headlinesConsidered: fresh.length, llmCalls, estimates, notes, collateral };
}

/** Estimate one market from one headline, decide, risk-check and (if it passes) build the proposal. */
export async function estimateAndPropose(p: {
  store: Store; analyst: Analyst | null; client: PublicClient; marketAddress: Address; userAddress: Address;
  cfg: RiskConfig; policy?: PredictionPolicy; slippageBps?: number; now: () => number;
  headline: NewsItem; market: OnchainMarket; openMarkets: OnchainMarket[]; referenceYes: number | null;
}): Promise<NewsEstimate> {
  const { store, client, marketAddress, userAddress, cfg, now, headline: h, market } = p;
  const decisionId = randomUUID();
  const poolYes = poolYesPrice(market);
  const base = { decisionId, headline: h, market, referenceYes: p.referenceYes };

  const r = await estimateEvent(p.analyst!, {
    market: { question: market.question, yes_price: poolYes, ends: iso(market.closesAt), reference_url: `polymarket:${market.referenceId}` },
    headlines: [{ title: h.title, source: h.source, source_tier: h.tier, publishedAt: iso(h.publishedAt), summary: h.summary }],
    now: iso(now()),
  });
  const analysis = r.ok ? r.value : null;
  const analysisError = r.ok ? null : `${r.reason}: ${r.detail}`;

  const token = await collateralOf(client, marketAddress);
  const usdc = await usdcState(client, userAddress, marketAddress, token);
  const bankrollUsd = Number(usdc.balance) / 1e6;
  const decision = analysis
    ? decidePrediction({
        estimatedYes: analysis.estimated_yes_probability, referenceYes: p.referenceYes ?? poolYes,
        pool: market, bankrollUsd, maxStakeUsd: allocationCapUsd(cfg.maxTradeAllocationPct, bankrollUsd), policy: p.policy ?? DEFAULT_PREDICTION_POLICY,
      })
    : { action: "HOLD" as const, reasons: [`No estimate (${analysisError}).`], edge: null, stakeUsd: 0 };

  const inputs = {
    headline: { url: h.url, title: h.title, source: h.source, tier: h.tier, publishedAt: h.publishedAt },
    market: { address: marketAddress, id: market.id, question: market.question, referenceId: market.referenceId, yesReserve: String(market.yesReserve), noReserve: String(market.noReserve) },
    poolYes, referenceYes: p.referenceYes, bankrollUsd,
  };
  await store.saveDecision({
    id: decisionId, agentId: NEWS_AGENT.id, action: decision.action, confidence: analysis?.confidence ?? null,
    subject: market.question, inputs, inputsHash: hashPayload(inputs), analysis: { estimate: analysis, decision: decision.reasons },
    model: r.model, createdAt: now(),
  });
  if (decision.action === "HOLD" || !decision.edge) {
    return { ...base, analysis, analysisError, action: "HOLD", reasons: decision.reasons, risk: null, proposal: null };
  }

  // Executable on-chain quote must agree with the TS mirror the decision used.
  const yes = decision.action === "BUY_YES";
  const collateralIn = BigInt(Math.floor(decision.stakeUsd * 1e6));
  const q = await quoteMarketBuy(client, marketAddress, market.id, yes, collateralIn);
  const reasons = [...decision.reasons];
  if (q.sharesOut !== decision.edge.sharesOut) reasons.push("On-chain quote differs from the decision's quote (pool moved).");
  const slippageBps = p.slippageBps ?? 50;
  const minShares = (q.sharesOut * BigInt(10_000 - slippageBps)) / 10_000n;

  // Exposure: value of positions held across open markets, at pool prices.
  const exposureUsd = await positionsValueUsd(client, marketAddress, userAddress, p.openMarkets);
  const portfolio = await store.portfolioState(NEWS_AGENT.id, { valueUsd: bankrollUsd + exposureUsd, exposureUsd });
  const asset = `${marketAddress}:${market.id}`;
  const risk = evaluateRisk({
    agentId: NEWS_AGENT.id, chain: "sepolia", asset, side: decision.action, sizeUsd: decision.stakeUsd,
    slippagePct: slippageBps / 100, priceImpactPct: decision.edge.priceImpactPct,
    liquidityUsd: Number(market.yesReserve + market.noReserve) / 1e6 / 2,
    confidence: analysis?.confidence ?? Number.NaN, dataTimestamp: h.publishedAt, quoteTimestamp: q.quotedAt,
    requiredBalance: decision.stakeUsd, availableBalance: bankrollUsd, increasesExposure: true,
  }, portfolio, cfg, { now: now(), killSwitch: await store.killSwitchActive() });
  await store.saveRisk({ decisionId, phase: "propose", pass: risk.pass, checks: risk.checks, config: cfg, createdAt: now() });
  if (!risk.pass) return { ...base, analysis, analysisError, action: decision.action, reasons, risk, proposal: null };

  const calls: UnsignedEvmCall[] = [];
  if (usdc.allowance < collateralIn) calls.push(buildUsdcApprove(marketAddress, collateralIn, token));
  calls.push(buildMarketBuy(marketAddress, market.id, yes, collateralIn, minShares));
  const txPayload = JSON.stringify(calls);
  const proposal: ProposalRecord = {
    id: randomUUID(), decisionId, agentId: NEWS_AGENT.id, chain: "sepolia", venue: "tradynt-binary-market",
    summary: {
      side: decision.action, asset, market: asset, wallet: userAddress, question: market.question, stake: `${decision.stakeUsd.toFixed(2)} USDC`,
      expectedShares: `${Number(q.sharesOut) / 1e6}`, minShares: `${Number(minShares) / 1e6}`,
      avgPrice: `${(decision.edge.avgFillPrice * 100).toFixed(1)}¢`, estimate: `${(decision.edge.estimatedProb * 100).toFixed(1)}%`,
      edge: `${(decision.edge.edge * 100).toFixed(1)} pts`, expectedValue: `$${decision.edge.expectedValueUsd.toFixed(2)}`,
      priceImpact: `${decision.edge.priceImpactPct.toFixed(2)}%`, headline: h.title, steps: String(calls.length),
    },
    txPayload, payloadHash: sha256(txPayload),
    quote: { collateralIn: collateralIn.toString(), sharesOut: q.sharesOut.toString(), fee: q.fee.toString() }, quotedAt: q.quotedAt,
    status: "pending_approval", expiresAt: now() + 120, createdAt: now(),
  };
  await store.saveProposal(proposal);
  return { ...base, analysis, analysisError, action: decision.action, reasons, risk, proposal };
}

async function positionsValueUsd(client: PublicClient, market: Address, user: Address, markets: OnchainMarket[]): Promise<number> {
  let total = 0;
  for (const m of markets) {
    const [y, n] = await Promise.all([
      client.readContract({ address: market, abi: BINARY_MARKET_ABI, functionName: "yesShares", args: [BigInt(m.id), user] }),
      client.readContract({ address: market, abi: BINARY_MARKET_ABI, functionName: "noShares", args: [BigInt(m.id), user] }),
    ]);
    const py = poolYesPrice(m);
    total += (Number(y) / 1e6) * py + (Number(n) / 1e6) * (1 - py);
  }
  return total;
}
