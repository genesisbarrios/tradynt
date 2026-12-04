import type { Candle, MomentumAction, Regime } from "@tradynt/shared";
import { atr, ema, last, rsi, volumeRatio } from "./indicators";

export type MomentumConfig = {
  /** ATR as % of price above which the market counts as high volatility. */
  highVolAtrPct: number;
  /** Minimum EMA20/EMA50 spread (in %) to call a trend. */
  minTrendSpreadPct: number;
  /** Volume ratio needed to confirm a breakout signal. */
  minVolumeRatio: number;
};

export const DEFAULT_MOMENTUM_CONFIG: MomentumConfig = {
  highVolAtrPct: 4,
  minTrendSpreadPct: 0.25,
  minVolumeRatio: 1.2,
};

export type MomentumSnapshot = {
  price: number;
  ema20: number;
  ema50: number;
  emaSpreadPct: number;
  ema20Slope: number; // % change of EMA20 over the last 3 values
  rsi14: number;
  atr14: number;
  atrPct: number;
  volumeRatio: number | null;
  regime: Regime;
  signal: MomentumAction;
  /** Plain-language reasons the rules produced this signal (fed to the LLM and shown in the UI). */
  reasons: string[];
};

/** Needs at least 51 candles (EMA50 + slope). Returns null when there isn't enough data. */
export function analyzeMomentum(candles: Candle[], cfg: MomentumConfig = DEFAULT_MOMENTUM_CONFIG): MomentumSnapshot | null {
  if (candles.length < 53) return null;
  const closes = candles.map((c) => c.close);
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const r = rsi(closes, 14);
  const a = atr(candles, 14);
  const price = closes[closes.length - 1]!;
  const ema20 = last(e20)!;
  const ema50 = last(e50)!;
  const rsi14 = last(r)!;
  const atr14 = last(a)!;
  const e20Prev = e20[e20.length - 4]!;
  const ema20Slope = ((ema20 - e20Prev) / e20Prev) * 100;
  const emaSpreadPct = ((ema20 - ema50) / ema50) * 100;
  const atrPct = (atr14 / price) * 100;
  const vr = volumeRatio(candles, 20);

  const reasons: string[] = [];
  let regime: Regime;
  if (atrPct >= cfg.highVolAtrPct) {
    regime = "high_volatility";
    reasons.push(`ATR is ${atrPct.toFixed(2)}% of price (≥ ${cfg.highVolAtrPct}%), so the market is in a high-volatility regime.`);
  } else if (emaSpreadPct >= cfg.minTrendSpreadPct && ema20Slope > 0) {
    regime = "bullish";
    reasons.push(`EMA20 is ${emaSpreadPct.toFixed(2)}% above EMA50 and rising.`);
  } else if (emaSpreadPct <= -cfg.minTrendSpreadPct && ema20Slope < 0) {
    regime = "bearish";
    reasons.push(`EMA20 is ${Math.abs(emaSpreadPct).toFixed(2)}% below EMA50 and falling.`);
  } else {
    regime = "sideways";
    reasons.push(`EMA20 and EMA50 are within ${cfg.minTrendSpreadPct}% of each other, so there is no clear trend.`);
  }

  let signal: MomentumAction = "HOLD";
  const volOk = vr !== null && vr >= cfg.minVolumeRatio;
  if (regime === "bullish") {
    if (rsi14 >= 50 && rsi14 <= 70 && volOk) {
      signal = "BUY";
      reasons.push(`RSI ${rsi14.toFixed(1)} confirms momentum without being overbought, and volume is ${vr!.toFixed(2)}× average.`);
    } else if (rsi14 > 70) reasons.push(`RSI ${rsi14.toFixed(1)} is overbought, so no new entry.`);
    else if (!volOk) reasons.push(`Volume (${vr?.toFixed(2) ?? "n/a"}× average) does not confirm the move.`);
    else reasons.push(`RSI ${rsi14.toFixed(1)} is below 50, so momentum is not confirmed.`);
  } else if (regime === "bearish") {
    if (rsi14 < 50 && rsi14 >= 30) {
      signal = "SELL";
      reasons.push(`RSI ${rsi14.toFixed(1)} confirms downside momentum without being oversold.`);
    } else if (rsi14 < 30) reasons.push(`RSI ${rsi14.toFixed(1)} is oversold, so selling here risks a bounce.`);
    else reasons.push(`RSI ${rsi14.toFixed(1)} has not confirmed the downtrend.`);
  } else if (regime === "high_volatility") {
    reasons.push("No new positions in a high-volatility regime.");
  }

  return { price, ema20, ema50, emaSpreadPct, ema20Slope, rsi14, atr14, atrPct, volumeRatio: vr, regime, signal, reasons };
}
