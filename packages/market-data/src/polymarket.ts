import { POLYMARKET } from "@tradynt/shared";

// Read-only Polymarket Gamma client. Used as the market-implied probability reference.
// No orders are placed on Polymarket.

export type GammaMarket = {
  id: string;
  question: string;
  slug: string;
  endDate: string;
  liquidity: number;
  volume24hr: number;
  outcomes: string[];
  outcomePrices: number[]; // same order as outcomes
  yesPrice: number | null;
  url: string;
};

type RawGamma = {
  id: string; question: string; slug: string; endDate: string; liquidity?: string | number; volume24hr?: number;
  outcomes?: string; outcomePrices?: string; events?: { slug: string }[];
};

const parse = (m: RawGamma): GammaMarket => {
  const outcomes: string[] = m.outcomes ? JSON.parse(m.outcomes) : [];
  const prices: number[] = m.outcomePrices ? (JSON.parse(m.outcomePrices) as string[]).map(Number) : [];
  const yesIdx = outcomes.findIndex((o) => o.toLowerCase() === "yes");
  const eventSlug = m.events?.[0]?.slug ?? m.slug;
  return {
    id: m.id, question: m.question, slug: m.slug, endDate: m.endDate,
    liquidity: Number(m.liquidity ?? 0), volume24hr: m.volume24hr ?? 0,
    outcomes, outcomePrices: prices, yesPrice: yesIdx >= 0 ? prices[yesIdx] ?? null : null,
    url: `https://polymarket.com/event/${eventSlug}`,
  };
};

export async function listActiveMarkets(opts: { limit?: number; tagId?: number } = {}): Promise<GammaMarket[]> {
  const q = new URLSearchParams({ active: "true", closed: "false", limit: String(opts.limit ?? 100), order: "volume24hr", ascending: "false" });
  if (opts.tagId) q.set("tag_id", String(opts.tagId));
  const res = await fetch(`${POLYMARKET.gammaApi}/markets?${q}`);
  if (!res.ok) throw new Error(`Gamma ${res.status}`);
  const now = Date.now();
  // Gamma can list markets as active after their end date; only keep ones still open.
  return ((await res.json()) as RawGamma[]).map(parse)
    .filter((m) => m.yesPrice !== null && (!m.endDate || Date.parse(m.endDate) > now));
}

export async function getMarket(id: string): Promise<GammaMarket> {
  const res = await fetch(`${POLYMARKET.gammaApi}/markets/${id}`);
  if (!res.ok) throw new Error(`Gamma ${res.status}`);
  return parse((await res.json()) as RawGamma);
}
