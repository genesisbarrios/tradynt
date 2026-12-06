import { describe, expect, it } from "vitest";
import { EventAnalysisSchema, MarketMatchSchema, MomentumAnalysisSchema, RuleAnalyst, momentumConfidence } from "./index";

const a = new RuleAnalyst();
const snap = { signal: "BUY", regime: "bullish", rsi14: 60, emaSpreadPct: 1.5, volumeRatio: 1.4, reasons: ["EMA20 > EMA50"] };

describe("RuleAnalyst (no AI)", () => {
  it("scores momentum confidence from indicators", () => {
    expect(momentumConfidence(snap)).toBe(90);
    expect(momentumConfidence({ ...snap, regime: "high_volatility", volumeRatio: null })).toBeLessThan(75);
    expect(momentumConfidence({ ...snap, signal: "HOLD" })).toBe(0);
  });
  it("confirms the rule signal and labels itself", async () => {
    const r = await a.analyze({ schema: MomentumAnalysisSchema, system: "", task: "", data: { snapshot: snap } });
    expect(r.ok && r.value.recommendation).toBe("BUY");
    expect(r.model).toContain("no AI");
  });
  it("matches by keyword overlap", async () => {
    const r = await a.analyze({ schema: MarketMatchSchema, system: "", task: "", data: {
      headline: { title: "Fed cuts interest rates in December", summary: "" },
      markets: [{ market_id: "1", question: "Will the Fed cut interest rates in December?" }, { market_id: "2", question: "Will Bitcoin hit 200k?" }],
    } });
    expect(r.ok && r.value.matches.map((m) => m.market_id)).toEqual(["1"]);
  });
  it("never creates a news edge", async () => {
    const r = await a.analyze({ schema: EventAnalysisSchema, system: "", task: "", data: { market: { question: "q", yes_price: 0.42 } } });
    expect(r.ok && [r.value.estimated_yes_probability, r.value.confidence]).toEqual([0.42, 0]);
  });
});
