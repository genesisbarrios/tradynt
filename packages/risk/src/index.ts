// Deterministic risk engine shared by every Tradynt agent.
// Pure functions only: no I/O, no LLM. Missing inputs fail closed.

export type RiskConfig = {
  maxTradeAllocationPct: number; // of portfolio value
  maxPortfolioExposurePct: number;
  maxDailyDrawdownPct: number;
  maxSlippagePct: number;
  maxPriceImpactPct: number;
  minConfidence: number; // 0–100
  maxDataAgeSec: number;
  maxQuoteAgeSec: number;
  maxDailyTrades: number;
  lossCooldownCount: number; // consecutive losses that trigger the cooldown
  lossCooldownSec: number;
  duplicateWindowSec: number;
  minLiquidityUsd: number;
  allowlist: Record<string, string[]>; // chain -> allowed asset or market ids
};

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  maxTradeAllocationPct: 5,
  maxPortfolioExposurePct: 25,
  maxDailyDrawdownPct: 3,
  maxSlippagePct: 0.5,
  maxPriceImpactPct: 0.5,
  minConfidence: 75,
  maxDataAgeSec: 60,
  maxQuoteAgeSec: 30,
  maxDailyTrades: 10,
  lossCooldownCount: 3,
  lossCooldownSec: 2 * 60 * 60,
  duplicateWindowSec: 15 * 60,
  minLiquidityUsd: 1_000,
  allowlist: {},
};

export type TradeDraft = {
  agentId: string;
  chain: string; // "hedera-testnet" | "sepolia"
  asset: string; // token id / market id being bought (or sold)
  side: string; // BUY | SELL | BUY_YES | BUY_NO | SELL_POSITION
  sizeUsd: number;
  slippagePct: number;
  priceImpactPct: number | null; // null when the venue has no price impact (e.g. fixed-price market)
  liquidityUsd: number;
  confidence: number;
  dataTimestamp: number; // unix seconds of the market data the decision used
  quoteTimestamp: number; // unix seconds the executable quote was fetched
  requiredBalance: number; // in the input asset's units, incl. fees
  availableBalance: number;
  /** Does this trade add exposure (true) or reduce it (false)? */
  increasesExposure: boolean;
};

export type PortfolioState = {
  valueUsd: number;
  exposureUsd: number; // current value in risk assets
  dayStartValueUsd: number;
  tradesToday: number;
  consecutiveLosses: number;
  lastLossAt: number | null;
  recentProposals: { agentId: string; asset: string; side: string; createdAt: number }[];
};

export type Check = { name: string; pass: boolean; detail: string };
export type RiskResult = { pass: boolean; checks: Check[] };

const fin = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

export function evaluateRisk(
  draft: TradeDraft,
  portfolio: PortfolioState,
  cfg: RiskConfig,
  opts: { now: number; killSwitch: boolean },
): RiskResult {
  const checks: Check[] = [];
  const add = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });
  const { now } = opts;

  add("emergency_stop", !opts.killSwitch, opts.killSwitch ? "Emergency stop is active." : "Emergency stop is off.");

  const numbers = [draft.sizeUsd, draft.slippagePct, draft.liquidityUsd, draft.confidence, draft.dataTimestamp, draft.quoteTimestamp,
    draft.requiredBalance, draft.availableBalance, portfolio.valueUsd, portfolio.exposureUsd, portfolio.dayStartValueUsd];
  const inputsOk = numbers.every(fin) && (draft.priceImpactPct === null || fin(draft.priceImpactPct)) && portfolio.valueUsd > 0;
  add("inputs_complete", inputsOk, inputsOk ? "All risk inputs present." : "Missing or invalid risk inputs (fail closed).");
  if (!inputsOk) return { pass: false, checks };

  const allowed = cfg.allowlist[draft.chain];
  const listed = !!allowed && allowed.includes(draft.asset);
  add("allowlist", listed, listed ? `${draft.asset} is allowlisted on ${draft.chain}.` : `${draft.asset} is not allowlisted on ${draft.chain}.`);

  const allocPct = (draft.sizeUsd / portfolio.valueUsd) * 100;
  add("trade_allocation", allocPct <= cfg.maxTradeAllocationPct, `Trade is ${allocPct.toFixed(2)}% of portfolio (max ${cfg.maxTradeAllocationPct}%).`);

  const newExposure = portfolio.exposureUsd + (draft.increasesExposure ? draft.sizeUsd : 0);
  const expPct = (newExposure / portfolio.valueUsd) * 100;
  add("portfolio_exposure", !draft.increasesExposure || expPct <= cfg.maxPortfolioExposurePct,
    `Exposure after trade ${expPct.toFixed(2)}% (max ${cfg.maxPortfolioExposurePct}%).`);

  const ddPct = ((portfolio.dayStartValueUsd - portfolio.valueUsd) / portfolio.dayStartValueUsd) * 100;
  add("daily_drawdown", !draft.increasesExposure || ddPct < cfg.maxDailyDrawdownPct,
    `Down ${Math.max(ddPct, 0).toFixed(2)}% today (limit ${cfg.maxDailyDrawdownPct}%).`);

  add("slippage", draft.slippagePct <= cfg.maxSlippagePct, `Slippage ${draft.slippagePct}% (max ${cfg.maxSlippagePct}%).`);
  if (draft.priceImpactPct !== null) {
    add("price_impact", draft.priceImpactPct <= cfg.maxPriceImpactPct, `Price impact ${draft.priceImpactPct.toFixed(3)}% (max ${cfg.maxPriceImpactPct}%).`);
  }
  add("confidence", draft.confidence >= cfg.minConfidence, `AI confidence ${draft.confidence} (min ${cfg.minConfidence}).`);

  const dataAge = now - draft.dataTimestamp;
  add("data_freshness", dataAge >= 0 && dataAge <= cfg.maxDataAgeSec, `Market data is ${dataAge}s old (max ${cfg.maxDataAgeSec}s).`);
  const quoteAge = now - draft.quoteTimestamp;
  add("quote_freshness", quoteAge >= 0 && quoteAge <= cfg.maxQuoteAgeSec, `Quote is ${quoteAge}s old (max ${cfg.maxQuoteAgeSec}s).`);

  add("liquidity", draft.liquidityUsd >= cfg.minLiquidityUsd, `Liquidity $${draft.liquidityUsd.toFixed(0)} (min $${cfg.minLiquidityUsd}).`);
  add("balance", draft.availableBalance >= draft.requiredBalance, `Balance ${draft.availableBalance} vs required ${draft.requiredBalance}.`);

  const dup = portfolio.recentProposals.some((p) => p.agentId === draft.agentId && p.asset === draft.asset && p.side === draft.side
    && now - p.createdAt < cfg.duplicateWindowSec);
  add("duplicate", !dup, dup ? "Same proposal was made recently." : "No duplicate proposal.");

  add("daily_trades", portfolio.tradesToday < cfg.maxDailyTrades, `${portfolio.tradesToday} trades today (max ${cfg.maxDailyTrades}).`);

  const cooling = portfolio.consecutiveLosses >= cfg.lossCooldownCount && portfolio.lastLossAt !== null
    && now - portfolio.lastLossAt < cfg.lossCooldownSec;
  add("loss_cooldown", !draft.increasesExposure || !cooling,
    cooling ? `${portfolio.consecutiveLosses} losses in a row; cooling down.` : "No loss cooldown.");

  return { pass: checks.every((c) => c.pass), checks };
}

/** Approval is only valid if the exact payload is unchanged and nothing expired. */
export function approvalStillValid(p: {
  proposalPayloadHash: string;
  approvedPayloadHash: string;
  quoteTimestamp: number;
  approvalExpiresAt: number;
  now: number;
  maxQuoteAgeSec: number;
}): Check {
  if (p.proposalPayloadHash !== p.approvedPayloadHash) return { name: "payload_unchanged", pass: false, detail: "Transaction changed after approval." };
  if (p.now > p.approvalExpiresAt) return { name: "approval_expiry", pass: false, detail: "Approval expired." };
  if (p.now - p.quoteTimestamp > p.maxQuoteAgeSec) return { name: "quote_freshness", pass: false, detail: "Quote expired." };
  return { name: "approval_valid", pass: true, detail: "Approval matches the exact transaction and is current." };
}
