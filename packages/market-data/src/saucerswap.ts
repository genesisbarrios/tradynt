import type { Candle } from "@tradynt/shared";
import { HEDERA_MAINNET_DATA, HEDERA_TESTNET } from "@tradynt/shared";

export type SaucerInterval = "FIVEMIN" | "HOUR" | "DAY";

type RawCandle = {
  open: number; high: number; low: number; close: number;
  volumeUsd: string; liquidityUsd: string; startTimestampSeconds: number; timestampSeconds: number;
};

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`SaucerSwap ${res.status} for ${url}: ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<T>;
}

export type CandleSeries = { candles: Candle[]; liquidityUsd: number; fetchedAt: number; lastCandleTs: number };

/**
 * Mainnet (read-only) candles for a token, priced in HBAR (SaucerSwap returns tinybar-scaled prices).
 * Volume is in USD. FIVEMIN is limited by the API to ranges of 2 days or less.
 */
export async function getMainnetCandles(tokenId: string, interval: SaucerInterval, lookbackSec: number): Promise<CandleSeries> {
  const to = Math.floor(Date.now() / 1000);
  const from = to - lookbackSec;
  const raw = await getJson<RawCandle[]>(`${HEDERA_MAINNET_DATA.saucerApi}/tokens/prices/${tokenId}?interval=${interval}&from=${from}&to=${to}`);
  const sorted = [...raw].sort((a, b) => a.startTimestampSeconds - b.startTimestampSeconds);
  const scale = 1e8; // tinybar -> HBAR
  const candles = sorted.map((c) => ({
    ts: c.startTimestampSeconds,
    open: c.open / scale, high: c.high / scale, low: c.low / scale, close: c.close / scale,
    volume: Number(c.volumeUsd),
  }));
  const lastRaw = sorted[sorted.length - 1];
  return {
    candles,
    liquidityUsd: lastRaw ? Number(lastRaw.liquidityUsd) : 0,
    fetchedAt: to,
    lastCandleTs: lastRaw ? lastRaw.timestampSeconds : 0,
  };
}

export type SaucerPool = {
  id: number; fee: number; liquidity: string; sqrtRatioX96: string; tickCurrent: number;
  tokenA: { id: string; symbol: string; decimals: number };
  tokenB: { id: string; symbol: string; decimals: number };
};

/** Testnet V2 pools (where execution happens). */
export const getTestnetPools = () => getJson<SaucerPool[]>(`${HEDERA_TESTNET.saucerApi}/v2/pools`);

export async function findTestnetPool(tokenX: string, tokenY: string, fee?: number): Promise<SaucerPool | undefined> {
  const pools = await getTestnetPools();
  return pools.find((p) => {
    const ids = [p.tokenA.id, p.tokenB.id];
    return ids.includes(tokenX) && ids.includes(tokenY) && (fee === undefined || p.fee === fee) && BigInt(p.liquidity) > 0n;
  });
}
