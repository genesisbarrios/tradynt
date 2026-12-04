import { describe, expect, it } from "vitest";
import { DEFAULT_RISK_CONFIG, evaluateRisk } from "@tradynt/risk";
import { allocationCapUsd } from "./momentum";

describe("allocationCapUsd", () => {
  it("always passes the strict allocation check, across many portfolio values", () => {
    for (let i = 0; i < 2000; i++) {
      const value = 1 + Math.random() * 100_000;
      const size = allocationCapUsd(5, value);
      const r = evaluateRisk({
        agentId: "a", chain: "c", asset: "x", side: "BUY", sizeUsd: size, slippagePct: 0, priceImpactPct: 0, liquidityUsd: 1e9,
        confidence: 100, dataTimestamp: 0, quoteTimestamp: 0, requiredBalance: 0, availableBalance: 1, increasesExposure: false,
      }, { valueUsd: value, exposureUsd: 0, dayStartValueUsd: value, tradesToday: 0, consecutiveLosses: 0, lastLossAt: null, recentProposals: [] },
      DEFAULT_RISK_CONFIG, { now: 0, killSwitch: false });
      expect(r.checks.find((c) => c.name === "trade_allocation")!.pass).toBe(true);
      expect(size).toBeGreaterThanOrEqual((value * 0.05) - 0.02);
    }
  });
  it("is zero for tiny portfolios", () => expect(allocationCapUsd(5, 0.1)).toBe(0));
});
