import { XMLParser } from "fast-xml-parser";

// News ingestion for the News Trader. Primary: curated RSS feeds (fast, reliable).
// Secondary: GDELT DOC API (keyless but limited to one request per 5s, so it's optional).

export type NewsSource = { id: string; name: string; url: string; tier: 1 | 2 | 3 };

/** Tier 1 = official primary source, tier 2 = major news outlet, tier 3 = other. */
export const NEWS_SOURCES: NewsSource[] = [
  { id: "fed", name: "Federal Reserve", url: "https://www.federalreserve.gov/feeds/press_all.xml", tier: 1 },
  { id: "sec", name: "SEC", url: "https://www.sec.gov/news/pressreleases.rss", tier: 1 },
  { id: "wsj-markets", name: "WSJ Markets", url: "https://feeds.a.dj.com/rss/RSSMarketsMain.xml", tier: 2 },
  { id: "cnbc", name: "CNBC", url: "https://www.cnbc.com/id/100003114/device/rss/rss.html", tier: 2 },
  { id: "bbc-world", name: "BBC World", url: "https://feeds.bbci.co.uk/news/world/rss.xml", tier: 2 },
];

export type NewsItem = {
  url: string;
  source: string;
  sourceId: string;
  tier: 1 | 2 | 3;
  title: string;
  summary: string;
  publishedAt: number; // unix seconds
};

const parser = new XMLParser({ ignoreAttributes: false, cdataPropName: false, trimValues: true });
const UA = "Mozilla/5.0 (compatible; TradyntNewsBot/0.1)";

const text = (v: unknown): string => {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (typeof v === "object" && "#text" in (v as Record<string, unknown>)) return String((v as Record<string, unknown>)["#text"]);
  return "";
};
const stripHtml = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();

export async function fetchFeed(src: NewsSource, timeoutMs = 10_000): Promise<NewsItem[]> {
  const res = await fetch(src.url, { headers: { "user-agent": UA, accept: "application/rss+xml, application/xml, text/xml" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${src.name} feed ${res.status}`);
  const doc = parser.parse(await res.text());
  const rawItems: Record<string, unknown>[] = [doc?.rss?.channel?.item ?? doc?.feed?.entry ?? []].flat();
  return rawItems.flatMap((it) => {
    const link = text(it.link) || text((it.link as Record<string, unknown>)?.["@_href"]) || text(it.guid);
    const title = stripHtml(text(it.title));
    const date = Date.parse(text(it.pubDate) || text(it.published) || text(it.updated) || text(it["dc:date"]));
    if (!link || !title || Number.isNaN(date)) return [];
    return [{
      url: link.trim(), source: src.name, sourceId: src.id, tier: src.tier, title,
      summary: stripHtml(text(it.description) || text(it.summary)).slice(0, 500),
      publishedAt: Math.floor(date / 1000),
    }];
  });
}

/** Normalized word set for near-duplicate detection across outlets. */
export function titleTokens(title: string): Set<string> {
  const stop = new Set(["the", "a", "an", "of", "to", "in", "on", "for", "and", "or", "is", "at", "by", "with", "as", "from", "its", "after", "says"]);
  return new Set(title.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 1 && !stop.has(w)));
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

const normUrl = (u: string) => u.replace(/[?#].*$/, "").replace(/\/$/, "").toLowerCase();

/**
 * Drops exact URL repeats and near-duplicate titles (Jaccard ≥ threshold), keeping the
 * best-tier, earliest report. Returns newest first.
 */
export function dedupeNews(items: NewsItem[], threshold = 0.6): NewsItem[] {
  const sorted = [...items].sort((a, b) => a.tier - b.tier || a.publishedAt - b.publishedAt);
  const kept: { item: NewsItem; tokens: Set<string> }[] = [];
  const seen = new Set<string>();
  for (const item of sorted) {
    const u = normUrl(item.url);
    if (seen.has(u)) continue;
    const tokens = titleTokens(item.title);
    if (kept.some((k) => jaccard(k.tokens, tokens) >= threshold)) continue;
    seen.add(u);
    kept.push({ item, tokens });
  }
  return kept.map((k) => k.item).sort((a, b) => b.publishedAt - a.publishedAt);
}

export type NewsFetchResult = { items: NewsItem[]; errors: { source: string; error: string }[]; fetchedAt: number };

/** Fetch all RSS sources in parallel; a failing source is reported, not fatal. */
export async function fetchNews(opts: { sources?: NewsSource[]; maxAgeSec?: number } = {}): Promise<NewsFetchResult> {
  const sources = opts.sources ?? NEWS_SOURCES;
  const now = Math.floor(Date.now() / 1000);
  const results = await Promise.allSettled(sources.map((s) => fetchFeed(s)));
  const items: NewsItem[] = [];
  const errors: { source: string; error: string }[] = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") items.push(...r.value);
    else errors.push({ source: sources[i]!.name, error: (r.reason as Error).message });
  });
  const maxAge = opts.maxAgeSec ?? 3 * 86400;
  return { items: dedupeNews(items.filter((n) => now - n.publishedAt <= maxAge && n.publishedAt <= now + 300)), errors, fetchedAt: now };
}
