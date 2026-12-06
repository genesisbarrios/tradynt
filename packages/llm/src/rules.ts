import type { z } from "zod";
import type { AnalyzeRequest, AnalyzeResult, Analyst } from "./client";
import { MomentumAnalysisSchema } from "./momentum";
import { EventAnalysisSchema, MarketMatchSchema } from "./news";

// Fallback when ANTHROPIC_API_KEY isn't set. No AI: every output is a fixed rule over the
// deterministic indicators, labelled "rules-v1 (no AI)" wherever a model name is shown.
// - Momentum: confirms the rule signal; confidence is scored from trend, volume, RSI and EMA spread.
// - News matching: keyword overlap between headline and market question.
// - News estimate: echoes the market price with zero confidence (rules can't read the news), so it
//   never creates an edge and the News Trader never trades on it.

export const RULES_MODEL = "rules-v1 (no AI)";

const STOP = new Set("the a an of to in on for and or is are be will by with at as from that this it its who what when than after before over under into about".split(" "));
const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));

export function momentumConfidence(s: { signal: string; regime: string; rsi14: number; emaSpreadPct: number; volumeRatio: number | null }): number {
  if (s.signal === "HOLD") return 0;
  const buy = s.signal === "BUY";
  let c = 60;
  if ((buy && s.regime === "bullish") || (!buy && s.regime === "bearish")) c += 10;
  if (s.regime === "high_volatility") c -= 15;
  if ((s.volumeRatio ?? 0) >= 1.2) c += 10;
  if (buy ? s.rsi14 >= 50 && s.rsi14 <= 70 : s.rsi14 >= 30 && s.rsi14 <= 50) c += 5;
  if (Math.abs(s.emaSpreadPct) >= 1) c += 5;
  return Math.max(0, Math.min(90, c));
}

export class RuleAnalyst implements Analyst {
  readonly model = RULES_MODEL;

  async analyze<S extends z.ZodType>(req: AnalyzeRequest<S>): Promise<AnalyzeResult<z.infer<S>>> {
    const ok = (value: unknown): AnalyzeResult<z.infer<S>> => {
      const parsed = req.schema.safeParse(value);
      return parsed.success
        ? { ok: true, value: parsed.data, model: this.model, usage: { input: 0, output: 0 } }
        : { ok: false, reason: "invalid_output", detail: parsed.error.message.slice(0, 300), model: this.model };
    };
    const d = req.data as Record<string, unknown>;
    const schema: unknown = req.schema;

    if (schema === MomentumAnalysisSchema) {
      const s = d.snapshot as { signal: "BUY" | "SELL" | "HOLD"; regime: string; rsi14: number; emaSpreadPct: number; volumeRatio: number | null; reasons?: string[] };
      const confidence = momentumConfidence(s);
      return ok({
        regime_assessment: `Rule-based: regime ${s.regime}, RSI ${s.rsi14.toFixed(1)}, EMA spread ${s.emaSpreadPct.toFixed(2)}%.`,
        agrees_with_rules: true,
        recommendation: s.signal,
        confidence,
        key_drivers: s.reasons?.length ? s.reasons : [`signal ${s.signal}`],
        risks: ["No AI review: confidence is a fixed score over indicators, not a judgement."],
        invalidation: s.signal === "BUY" ? "EMA20 crosses below EMA50 or RSI drops under 45." : s.signal === "SELL" ? "EMA20 crosses above EMA50 or RSI rises over 55." : "n/a",
        explanation: `No AI configured, so this uses the rule signal (${s.signal}) with a confidence of ${confidence} scored from trend, volume, RSI and EMA spread.`,
      });
    }

    if (schema === MarketMatchSchema) {
      const h = d.headline as { title: string; summary: string };
      const hw = words(`${h.title} ${h.summary}`);
      const markets = d.markets as { market_id: string; question: string }[];
      const matches = markets
        .map((m) => {
          const shared = [...words(m.question)].filter((w) => hw.has(w));
          return { market_id: m.market_id, relevance: Math.min(100, shared.length * 25), why: `Shared keywords: ${shared.join(", ")}` };
        })
        .filter((m) => m.relevance >= 50);
      return ok({ matches });
    }

    if (schema === EventAnalysisSchema) {
      const m = d.market as { question: string; yes_price: number };
      return ok({
        event_summary: "No AI configured; headlines were not interpreted.",
        entities: [], claims: [], conflicting_reports: [],
        freshness: "n/a",
        estimated_yes_probability: m.yes_price,
        confidence: 0,
        rationale: "Rules can't read news, so the estimate equals the market price and no trade is proposed.",
        risk_factors: [], would_change_estimate: "Configuring an AI analyst.",
      });
    }

    return { ok: false, reason: "invalid_output", detail: "RuleAnalyst has no rule for this request", model: this.model };
  }
}
