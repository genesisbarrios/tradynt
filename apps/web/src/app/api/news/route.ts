import { connection } from "next/server";
import { fetchNews, NEWS_SOURCES } from "@tradynt/market-data";

// Deduplicated headlines from curated RSS sources (official sources rank above news outlets).
export async function GET() {
  await connection();
  const r = await fetchNews({ maxAgeSec: 2 * 86400 });
  return Response.json({ ...r, items: r.items.slice(0, 60), sources: NEWS_SOURCES.map(({ name, tier }) => ({ name, tier })) });
}
