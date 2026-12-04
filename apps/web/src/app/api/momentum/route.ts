import { connection } from "next/server";
import { HEDERA_MAINNET_DATA, HEDERA_TESTNET } from "@tradynt/shared";
import { getMainnetCandles } from "@tradynt/market-data";
import { analyzeMomentum, ema, rsi } from "@tradynt/strategy";
import { quoteExactInput, SAUCER_TESTNET } from "@tradynt/execution";

// Live momentum view for SAUCE/HBAR: indicators from mainnet hourly candles (read-only),
// executable quote from the SaucerSwap testnet pool where trades would run.
export async function GET() {
  await connection(); // always live, never prerendered

  const series = await getMainnetCandles(HEDERA_MAINNET_DATA.tokens.SAUCE.id, "HOUR", 6 * 86400);
  const closes = series.candles.map((c) => c.close);
  const snapshot = analyzeMomentum(series.candles);
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const r = rsi(closes, 14);
  // Align indicator arrays to candle timestamps (they start later than the candles).
  const tsAt = (offsetFromEnd: number) => series.candles[series.candles.length - offsetFromEnd]!.ts;
  const align = (vals: number[]) => vals.map((v, i) => ({ time: tsAt(vals.length - i), value: v }));

  let quote: { amountInHbar: number; amountOutSauce: number; quotedAt: number } | { error: string };
  try {
    const q = await quoteExactInput(SAUCER_TESTNET.whbarToken, HEDERA_TESTNET.tokens.SAUCE.id, 3000, 100_000_000n);
    quote = { amountInHbar: 1, amountOutSauce: Number(q.amountOut) / 1e6, quotedAt: q.quotedAt };
  } catch (e) {
    quote = { error: (e as Error).message.slice(0, 200) };
  }

  return Response.json({
    pair: "SAUCE/HBAR",
    dataSource: "SaucerSwap mainnet (read-only), hourly candles",
    executionVenue: "SaucerSwap V2 testnet pool #1 (fee 0.3%)",
    fetchedAt: series.fetchedAt,
    lastCandleEnd: series.lastCandleTs,
    liquidityUsd: series.liquidityUsd,
    candles: series.candles.map((c) => ({ time: c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume })),
    ema20: align(e20),
    ema50: align(e50),
    rsi14: align(r),
    snapshot,
    testnetQuote: quote,
  });
}
