import { z } from "zod";
import type { Analyst } from "./client";

// Step 1: which candidate markets does this headline actually affect?
export const MarketMatchSchema = z.object({
  matches: z.array(z.object({
    market_id: z.string(),
    relevance: z.number().int().min(0).max(100).describe("How directly the headline bears on this market's outcome."),
    why: z.string(),
  })).describe("Only markets the headline genuinely affects. Empty if none."),
});
export type MarketMatch = z.infer<typeof MarketMatchSchema>;

// Step 2: probability estimate for one market given the evidence.
export const EventAnalysisSchema = z.object({
  event_summary: z.string().describe("What happened, in one or two sentences."),
  entities: z.array(z.string()),
  claims: z.array(z.object({
    text: z.string(),
    type: z.enum(["verified_fact", "reported_claim", "speculation"]),
    source: z.string(),
  })).describe("Each claim the estimate relies on, classified."),
  conflicting_reports: z.array(z.string()).describe("Reports that contradict each other or the headline. Empty if none."),
  freshness: z.string().describe("How new the information is relative to the market's end date."),
  estimated_yes_probability: z.number().min(0).max(1),
  confidence: z.number().int().min(0).max(100).describe("Confidence in the estimate itself, not in YES."),
  rationale: z.string().describe("Why the estimate differs from (or matches) the market price, 2-4 sentences."),
  risk_factors: z.array(z.string()),
  would_change_estimate: z.string().describe("What new information would move the estimate materially."),
});
export type EventAnalysis = z.infer<typeof EventAnalysisSchema>;

const MATCH_SYSTEM = `You are the market-matching step of news.tradynt.eth, a prediction-market agent.
Given one headline and a list of open prediction markets, return only the markets whose outcome the headline directly affects.
Topical similarity is not enough: the headline must change the odds of that specific question. Prefer returning nothing over a weak match.`;

const ESTIMATE_SYSTEM = `You are the analysis step of news.tradynt.eth, a prediction-market agent.
Estimate the probability that the market resolves YES, using the headlines provided and general knowledge.
Rules:
- Separate verified facts (official sources, primary documents) from reported claims (attributed to sources) and speculation.
- A positive or negative headline is not a reason to trade by itself; ask whether it changes the specific outcome.
- Note conflicting reports and stale information.
- The market price is the crowd's estimate. Deviate from it only with a concrete reason, and say what it is.
- Your estimate feeds a deterministic sizing and risk engine, and a human approves every trade. You never execute anything.`;

export async function matchHeadlineToMarkets(analyst: Analyst, data: {
  headline: { title: string; source: string; publishedAt: string; summary: string };
  markets: { market_id: string; question: string; yes_price: number; ends: string }[];
}) {
  return analyst.analyze({
    schema: MarketMatchSchema,
    system: MATCH_SYSTEM,
    task: "Which of these markets does the headline directly affect?",
    data,
    effort: "low",
  });
}

export async function estimateEvent(analyst: Analyst, data: {
  market: { question: string; yes_price: number; ends: string; reference_url: string };
  headlines: { title: string; source: string; source_tier: number; publishedAt: string; summary: string }[];
  now: string;
}) {
  return analyst.analyze({
    schema: EventAnalysisSchema,
    system: ESTIMATE_SYSTEM,
    task: "Estimate the probability this market resolves YES.",
    data,
    effort: "high",
  });
}
