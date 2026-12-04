import { describe, expect, it } from "vitest";
import { dedupeNews, jaccard, titleTokens, type NewsItem } from "./news";

const item = (p: Partial<NewsItem>): NewsItem => ({
  url: "https://x.com/a", source: "X", sourceId: "x", tier: 2, title: "t", summary: "", publishedAt: 1000, ...p,
});

describe("news dedupe", () => {
  it("treats reworded headlines about the same event as duplicates", () => {
    const a = titleTokens("Fed holds interest rates steady at December meeting");
    const b = titleTokens("Federal Reserve holds interest rates steady at its December meeting");
    expect(jaccard(a, b)).toBeGreaterThan(0.6);
  });
  it("keeps the official source over a news outlet for the same story", () => {
    const out = dedupeNews([
      item({ url: "https://cnbc.com/1", source: "CNBC", tier: 2, title: "Fed holds interest rates steady at December meeting", publishedAt: 900 }),
      item({ url: "https://federalreserve.gov/1", source: "Federal Reserve", tier: 1, title: "Fed holds interest rates steady at December meeting", publishedAt: 950 }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.source).toBe("Federal Reserve");
  });
  it("drops exact URL repeats ignoring query strings", () => {
    const out = dedupeNews([
      item({ url: "https://a.com/story?utm=1", title: "Bitcoin falls below 50,000" }),
      item({ url: "https://a.com/story", title: "Bitcoin slides as ETF outflows grow" }),
    ]);
    expect(out).toHaveLength(1);
  });
  it("keeps distinct stories, newest first", () => {
    const out = dedupeNews([
      item({ url: "https://a.com/1", title: "Bitcoin falls below 50,000", publishedAt: 100 }),
      item({ url: "https://a.com/2", title: "SEC approves new crypto custody rule", publishedAt: 200 }),
    ]);
    expect(out.map((n) => n.publishedAt)).toEqual([200, 100]);
  });
});
