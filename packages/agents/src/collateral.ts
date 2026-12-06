import { randomUUID, createHash } from "node:crypto";
import { erc20Abi, formatEther, type Address, type PublicClient } from "viem";
import { DEFAULT_RISK_CONFIG, evaluateRisk, type RiskConfig, type RiskResult } from "@tradynt/risk";
import { NATIVE_ETH, buildUniswapSwap, type UniswapApi } from "@tradynt/execution";
import { hashPayload } from "@tradynt/audit";
import type { ProposalRecord, Store } from "./store";

// Collateral top-up for the News Trader: when the wallet has too little USDC to take a position,
// propose an ETH -> USDC swap through the Uniswap API. Rule-based (no AI); the risk engine still
// checks slippage, price impact, balance and duplicates, and the user approves and signs it.

export const COLLATERAL_ASSET = "uniswap:ETH->USDC";
export const GAS_BUFFER_WEI = 5_000_000_000_000_000n; // 0.005 ETH kept for gas

export const COLLATERAL_RISK_CONFIG: RiskConfig = {
  ...DEFAULT_RISK_CONFIG,
  // A funding swap converts between the wallet's own assets; it doesn't add market exposure.
  maxTradeAllocationPct: 50,
  maxSlippagePct: 1,
  maxPriceImpactPct: 2,
  minConfidence: 0,
  minLiquidityUsd: 100,
  allowlist: { sepolia: [COLLATERAL_ASSET] },
};

export type CollateralResult = {
  action: "SWAP_FOR_COLLATERAL" | "SKIP";
  reason: string;
  decisionId: string | null;
  risk: RiskResult | null;
  proposal: ProposalRecord | null;
};

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function proposeCollateralSwap(p: {
  store: Store;
  client: PublicClient;
  uniswap: UniswapApi;
  agentId: string;
  userAddress: Address;
  usdc: Address;
  amountInWei: bigint;
  minUsdc: number; // top up when the balance is below this
  slippagePct?: number;
  riskConfig?: RiskConfig;
  now?: () => number;
}): Promise<CollateralResult> {
  const now = p.now ?? (() => Math.floor(Date.now() / 1000));
  const skip = (reason: string): CollateralResult => ({ action: "SKIP", reason, decisionId: null, risk: null, proposal: null });

  const [usdcRaw, ethWei] = await Promise.all([
    p.client.readContract({ address: p.usdc, abi: erc20Abi, functionName: "balanceOf", args: [p.userAddress] }),
    p.client.getBalance({ address: p.userAddress }),
  ]);
  const usdcBalance = Number(usdcRaw) / 1e6;
  if (usdcBalance >= p.minUsdc) return skip(`Holds ${usdcBalance} USDC (top-up below ${p.minUsdc}).`);

  const open = [...await p.store.listProposals({ status: "pending_approval", agentId: p.agentId }), ...await p.store.listProposals({ status: "approved", agentId: p.agentId })]
    .filter((x) => x.venue === "uniswap");
  if (open.length > 0) return skip("A collateral swap is already waiting for approval.");
  if (ethWei < p.amountInWei + GAS_BUFFER_WEI) {
    return skip(`Needs ${formatEther(p.amountInWei + GAS_BUFFER_WEI)} ETH (swap + gas); holds ${formatEther(ethWei)}.`);
  }

  const slippagePct = p.slippagePct ?? 0.5;
  const swap = await buildUniswapSwap(p.uniswap, p.client, {
    wallet: p.userAddress, tokenIn: NATIVE_ETH, tokenOut: p.usdc, amountIn: p.amountInWei, slippagePct, now: now(),
    labels: { in: "ETH", out: "USDC", inDecimals: 18, outDecimals: 6 },
  });

  const expectedUsd = Number(swap.expectedOut) / 1e6;
  const usdPerEth = expectedUsd / Number(formatEther(p.amountInWei));
  const ethUsd = Number(formatEther(ethWei)) * usdPerEth;
  const impact = swap.priceImpactPct;
  const decisionId = randomUUID();
  const inputs = {
    wallet: p.userAddress, usdcBalance, ethBalance: formatEther(ethWei), amountIn: swap.amountIn.toString(),
    quote: { expectedOut: swap.expectedOut.toString(), minOut: swap.minOut.toString(), priceImpactPct: impact, route: swap.route, quoteId: swap.quoteId },
  };
  await p.store.saveDecision({
    id: decisionId, agentId: p.agentId, action: "SWAP_FOR_COLLATERAL", confidence: null, subject: "ETH → USDC (Uniswap)",
    inputs, inputsHash: hashPayload(inputs), analysis: { rule: `USDC balance ${usdcBalance} is below ${p.minUsdc}; swap ETH for collateral.` },
    model: null, createdAt: now(),
  });

  const cfg = p.riskConfig ?? COLLATERAL_RISK_CONFIG;
  const portfolio = await p.store.portfolioState(p.agentId, { valueUsd: usdcBalance + ethUsd, exposureUsd: 0 });
  const risk = evaluateRisk({
    agentId: p.agentId, chain: "sepolia", asset: COLLATERAL_ASSET, side: "SWAP", sizeUsd: expectedUsd,
    slippagePct, priceImpactPct: impact,
    // The API doesn't report pool depth in USD; estimate it from the quoted price impact.
    liquidityUsd: impact !== null && impact > 0 ? (expectedUsd * 100) / impact : expectedUsd * 1000,
    confidence: 100, // rule-based, not an AI estimate
    dataTimestamp: swap.quotedAt, quoteTimestamp: swap.quotedAt,
    requiredBalance: Number(formatEther(p.amountInWei + GAS_BUFFER_WEI)), availableBalance: Number(formatEther(ethWei)),
    increasesExposure: false,
  }, portfolio, cfg, { now: now(), killSwitch: await p.store.killSwitchActive() });
  await p.store.saveRisk({ decisionId, phase: "propose", pass: risk.pass, checks: risk.checks, config: cfg, createdAt: now() });
  if (!risk.pass) return { action: "SWAP_FOR_COLLATERAL", reason: "Blocked by risk checks.", decisionId, risk, proposal: null };

  const txPayload = JSON.stringify(swap.calls);
  const proposal: ProposalRecord = {
    id: randomUUID(), decisionId, agentId: p.agentId, chain: "sepolia", venue: "uniswap",
    summary: {
      side: "SWAP", asset: COLLATERAL_ASSET, wallet: p.userAddress,
      pay: `${formatEther(swap.amountIn)} ETH`, receive: `${expectedUsd.toFixed(2)} USDC`, minReceive: `${(Number(swap.minOut) / 1e6).toFixed(2)} USDC`,
      priceImpact: impact === null ? "n/a" : `${impact.toFixed(2)}%`, route: swap.route, slippage: `${slippagePct}%`,
      gasFeeUsd: swap.gasFeeUsd ?? "n/a", tokenOut: p.usdc, steps: String(swap.calls.length),
    },
    txPayload, payloadHash: sha256(txPayload),
    quote: { amountIn: swap.amountIn.toString(), expectedOut: swap.expectedOut.toString(), minOut: swap.minOut.toString(), tokenIn: NATIVE_ETH, tokenOut: p.usdc, quoteId: swap.quoteId, deadline: swap.deadline },
    quotedAt: swap.quotedAt, status: "pending_approval", expiresAt: Math.min(now() + 120, swap.deadline - 60), createdAt: now(),
  };
  await p.store.saveProposal(proposal);
  return { action: "SWAP_FOR_COLLATERAL", reason: `Proposed ${formatEther(swap.amountIn)} ETH → ~${expectedUsd.toFixed(2)} USDC.`, decisionId, risk, proposal };
}
