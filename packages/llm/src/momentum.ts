import { z } from "zod";
import type { Analyst } from "./client";

export const MomentumAnalysisSchema = z.object({
  regime_assessment: z.string().describe("What market conditions the data shows, in 1-2 sentences."),
  agrees_with_rules: z.boolean().describe("Whether you agree with the rule-based signal."),
  recommendation: z.enum(["BUY", "SELL", "HOLD"]),
  confidence: z.number().int().min(0).max(100),
  key_drivers: z.array(z.string()).describe("Indicators that most influenced the recommendation, each with its value."),
  risks: z.array(z.string()),
  invalidation: z.string().describe("Concrete condition that would invalidate the thesis, e.g. a price level or RSI threshold."),
  explanation: z.string().describe("Plain-language explanation for the user, 2-4 sentences."),
});
export type MomentumAnalysis = z.infer<typeof MomentumAnalysisSchema>;

const SYSTEM = `You are the analysis step of momentum.tradynt.eth, a momentum trading agent for SAUCE/HBAR.
You receive indicator values computed deterministically from hourly SaucerSwap mainnet candles, and the rule-based signal.
Your job is to interpret, not to invent data: only cite numbers present in the data block.
Be conservative. Recommend BUY or SELL only when the indicators clearly support it; otherwise HOLD.
If you disagree with the rule-based signal, recommend HOLD and say why.
A separate deterministic risk engine checks every trade after you, and a human approves it; you never execute anything.`;

export async function analyzeMomentumWithLlm(analyst: Analyst, data: {
  pair: string;
  snapshot: Record<string, unknown>;
  recentCloses: number[];
  liquidityUsd: number;
  dataAgeSec: number;
}) {
  const result = await analyst.analyze({
    schema: MomentumAnalysisSchema,
    system: SYSTEM,
    task: "Assess the current momentum setup and give your recommendation.",
    data,
    effort: "medium",
  });
  if (!result.ok) return result;
  // Guardrail: the LLM may only lower conviction. If it contradicts the rules, the action is HOLD.
  const rule = data.snapshot.signal;
  const v = result.value;
  if (v.recommendation !== "HOLD" && v.recommendation !== rule) {
    return { ...result, value: { ...v, recommendation: "HOLD" as const, agrees_with_rules: false } };
  }
  return result;
}
