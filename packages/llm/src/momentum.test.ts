import { describe, expect, it } from "vitest";
import type { Analyst } from "./client";
import { analyzeMomentumWithLlm, type MomentumAnalysis } from "./momentum";

const stub = (value: MomentumAnalysis): Analyst => ({
  model: "stub",
  analyze: async () => ({ ok: true, value, model: "stub", usage: { input: 0, output: 0 } }) as never,
});
const base: MomentumAnalysis = {
  regime_assessment: "x", agrees_with_rules: true, recommendation: "BUY", confidence: 80,
  key_drivers: [], risks: [], invalidation: "x", explanation: "x",
};
const data = (signal: string) => ({ pair: "SAUCE/HBAR", snapshot: { signal }, recentCloses: [], liquidityUsd: 1, dataAgeSec: 1 });

describe("LLM guardrail", () => {
  it("keeps a recommendation that matches the rules", async () => {
    const r = await analyzeMomentumWithLlm(stub(base), data("BUY"));
    expect(r.ok && r.value.recommendation).toBe("BUY");
  });
  it("forces HOLD when the LLM contradicts the rules", async () => {
    const r = await analyzeMomentumWithLlm(stub({ ...base, recommendation: "BUY" }), data("HOLD"));
    expect(r.ok && r.value.recommendation).toBe("HOLD");
    const s = await analyzeMomentumWithLlm(stub({ ...base, recommendation: "SELL" }), data("BUY"));
    expect(s.ok && s.value.recommendation).toBe("HOLD");
  });
  it("allows the LLM to downgrade to HOLD", async () => {
    const r = await analyzeMomentumWithLlm(stub({ ...base, recommendation: "HOLD" }), data("BUY"));
    expect(r.ok && r.value.recommendation).toBe("HOLD");
  });
});
