export type Candle = {
  ts: number; // start of interval, unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type Regime = "bullish" | "bearish" | "sideways" | "high_volatility";
export type MomentumAction = "BUY" | "SELL" | "HOLD";
export type PredictionAction = "BUY_YES" | "BUY_NO" | "SELL_POSITION" | "HOLD";
