import { connection } from "next/server";
import { listActiveMarkets } from "@tradynt/market-data";

// Real Polymarket markets (read-only reference prices for the News Trader).
export async function GET() {
  await connection();
  const markets = await listActiveMarkets({ limit: 60 });
  return Response.json({ source: "Polymarket Gamma API (read-only)", fetchedAt: Math.floor(Date.now() / 1000), markets });
}
