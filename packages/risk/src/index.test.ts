import { describe, expect, it } from "vitest";
import { approvalStillValid, DEFAULT_RISK_CONFIG, evaluateRisk, type PortfolioState, type TradeDraft } from "./index";

const now = 1_800_000_000;
const cfg = { ...DEFAULT_RISK_CONFIG, allowlist: { "hedera-testnet": ["0.0.1183558"] } };
const draft: TradeDraft = {
  agentId: "momentum", chain: "hedera-testnet", asset: "0.0.1183558", side: "BUY", sizeUsd: 40,
  slippagePct: 0.5, priceImpactPct: 0.1, liquidityUsd: 50_000, confidence: 80, dataTimestamp: now - 10,
  quoteTimestamp: now - 5, requiredBalance: 10, availableBalance: 20, increasesExposure: true,
};
const pf: PortfolioState = {
  valueUsd: 1000, exposureUsd: 100, dayStartValueUsd: 1000, tradesToday: 0, consecutiveLosses: 0, lastLossAt: null, recentProposals: [],
};
const run = (d: Partial<TradeDraft> = {}, p: Partial<PortfolioState> = {}, kill = false) =>
  evaluateRisk({ ...draft, ...d }, { ...pf, ...p }, cfg, { now, killSwitch: kill });
const failed = (r: ReturnType<typeof run>) => r.checks.filter((c) => !c.pass).map((c) => c.name);

describe("risk engine", () => {
  it("passes a compliant trade", () => {
    const r = run();
    expect(failed(r)).toEqual([]);
    expect(r.pass).toBe(true);
  });
  it("fails closed on missing inputs", () => {
    const r = run({ sizeUsd: Number.NaN });
    expect(r.pass).toBe(false);
    expect(failed(r)).toContain("inputs_complete");
  });
  it.each([
    [{ sizeUsd: 60 }, {}, "trade_allocation"],
    [{}, { exposureUsd: 230 }, "portfolio_exposure"],
    [{}, { valueUsd: 960, dayStartValueUsd: 1000 }, "daily_drawdown"],
    [{ slippagePct: 0.6 }, {}, "slippage"],
    [{ priceImpactPct: 0.7 }, {}, "price_impact"],
    [{ confidence: 74 }, {}, "confidence"],
    [{ dataTimestamp: now - 61 }, {}, "data_freshness"],
    [{ quoteTimestamp: now - 31 }, {}, "quote_freshness"],
    [{ liquidityUsd: 500 }, {}, "liquidity"],
    [{ availableBalance: 5 }, {}, "balance"],
    [{ asset: "0.0.999" }, {}, "allowlist"],
    [{}, { tradesToday: 10 }, "daily_trades"],
    [{}, { consecutiveLosses: 3, lastLossAt: now - 60 }, "loss_cooldown"],
    [{}, { recentProposals: [{ agentId: "momentum", asset: "0.0.1183558", side: "BUY", createdAt: now - 60 }] }, "duplicate"],
  ] as [Partial<TradeDraft>, Partial<PortfolioState>, string][])("blocks %j %j -> %s", (d, p, name) => {
    const r = run(d, p);
    expect(r.pass).toBe(false);
    expect(failed(r)).toContain(name);
  });
  it("emergency stop blocks everything", () => {
    expect(failed(run({}, {}, true))).toContain("emergency_stop");
  });
  it("reducing exposure is allowed during drawdown and cooldown", () => {
    const r = run({ side: "SELL", increasesExposure: false }, { valueUsd: 950, consecutiveLosses: 5, lastLossAt: now });
    expect(failed(r)).toEqual([]);
  });
  it("approval is void if the payload changed or expired", () => {
    const base = { proposalPayloadHash: "0xa", approvedPayloadHash: "0xa", quoteTimestamp: now - 5, approvalExpiresAt: now + 60, now, maxQuoteAgeSec: 30 };
    expect(approvalStillValid(base).pass).toBe(true);
    expect(approvalStillValid({ ...base, approvedPayloadHash: "0xb" }).pass).toBe(false);
    expect(approvalStillValid({ ...base, approvalExpiresAt: now - 1 }).pass).toBe(false);
    expect(approvalStillValid({ ...base, quoteTimestamp: now - 40 }).pass).toBe(false);
  });
});
