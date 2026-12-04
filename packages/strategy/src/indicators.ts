import type { Candle } from "@tradynt/shared";

/** Exponential moving average. Seeded with the SMA of the first `period` values. */
export function ema(values: number[], period: number): number[] {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const out = [prev];
  for (let i = period; i < values.length; i++) {
    prev = values[i]! * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

/** Wilder's RSI. Returns one value per close after the first `period` changes. */
export function rsi(closes: number[], period = 14): number[] {
  if (closes.length <= period) return [];
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i]! - closes[i - 1]!;
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  const toRsi = (g: number, l: number) => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));
  const out = [toRsi(gain, loss)];
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i]! - closes[i - 1]!;
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out.push(toRsi(gain, loss));
  }
  return out;
}

/** Wilder's Average True Range. */
export function atr(candles: Candle[], period = 14): number[] {
  if (candles.length <= period) return [];
  const tr: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i]!;
    const prevClose = candles[i - 1]!.close;
    tr.push(Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose)));
  }
  let prev = tr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const out = [prev];
  for (let i = period; i < tr.length; i++) {
    prev = (prev * (period - 1) + tr[i]!) / period;
    out.push(prev);
  }
  return out;
}

/** Latest volume divided by the average of the previous `period` volumes. */
export function volumeRatio(candles: Candle[], period = 20): number | null {
  if (candles.length < period + 1) return null;
  const last = candles[candles.length - 1]!.volume;
  const prev = candles.slice(-period - 1, -1);
  const avg = prev.reduce((a, c) => a + c.volume, 0) / period;
  return avg === 0 ? null : last / avg;
}

export const last = <T>(xs: T[]): T | undefined => xs[xs.length - 1];
