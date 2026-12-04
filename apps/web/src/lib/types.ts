import type { MomentumSnapshot } from "@tradynt/strategy";
import type { GammaMarket } from "@tradynt/market-data";

export type MomentumResponse = {
  pair: string;
  dataSource: string;
  executionVenue: string;
  fetchedAt: number;
  lastCandleEnd: number;
  liquidityUsd: number;
  candles: { time: number; open: number; high: number; low: number; close: number; volume: number }[];
  ema20: { time: number; value: number }[];
  ema50: { time: number; value: number }[];
  rsi14: { time: number; value: number }[];
  snapshot: MomentumSnapshot | null;
  testnetQuote: { amountInHbar: number; amountOutSauce: number; quotedAt: number } | { error: string };
};

export type MarketsResponse = { source: string; fetchedAt: number; markets: GammaMarket[] };
