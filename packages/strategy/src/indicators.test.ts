import { describe, expect, it } from "vitest";
import type { Candle } from "@tradynt/shared";
import { atr, ema, rsi, volumeRatio } from "./indicators";
import { analyzeMomentum } from "./momentum";

const mk = (closes: number[], vol = 100): Candle[] =>
  closes.map((c, i) => ({ ts: i * 3600, open: c, high: c * 1.002, low: c * 0.998, close: c, volume: vol }));

describe("indicators", () => {
  it("ema of a constant series is the constant", () => {
    expect(ema([5, 5, 5, 5, 5], 3)).toEqual([5, 5, 5]);
  });
  it("ema seeds with SMA then weights recent values", () => {
    const out = ema([1, 2, 3, 4], 3); // seed (1+2+3)/3 = 2, k = 0.5 -> 4*0.5 + 2*0.5 = 3
    expect(out).toEqual([2, 3]);
  });
  it("rsi is 100 for a strictly rising series and 0 for a falling one", () => {
    const up = Array.from({ length: 30 }, (_, i) => i + 1);
    expect(rsi(up).at(-1)).toBe(100);
    expect(rsi([...up].reverse()).at(-1)).toBe(0);
  });
  it("rsi matches the classic Wilder example within 0.1", () => {
    // StockCharts/Wilder sample closes. Their published 70.53 uses averages rounded to 0.24/0.10;
    // unrounded (avg gain 0.2385, avg loss 0.0999) the exact RSI is 70.46.
    const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28];
    expect(rsi(closes)[0]).toBeCloseTo(70.464, 2);
  });
  it("atr of flat candles equals the candle range", () => {
    const c = mk(Array(20).fill(100));
    expect(atr(c).at(-1)).toBeCloseTo(0.4, 6);
  });
  it("volume ratio compares last bar to prior average", () => {
    const c = mk(Array(21).fill(1));
    c[20]!.volume = 250;
    expect(volumeRatio(c)).toBe(2.5);
  });
});

describe("momentum", () => {
  it("needs enough candles", () => {
    expect(analyzeMomentum(mk(Array(40).fill(1)))).toBeNull();
  });
  it("sideways on a flat market -> HOLD", () => {
    const s = analyzeMomentum(mk(Array(80).fill(1)))!;
    expect(s.regime).toBe("sideways");
    expect(s.signal).toBe("HOLD");
  });
  it("steady uptrend with volume spike is bullish", () => {
    // Uptrend with small pullbacks so RSI stays below overbought.
    const closes = Array.from({ length: 80 }, (_, i) => 100 * (1 + 0.003 * i) * (i % 2 ? 0.996 : 1));
    const c = mk(closes);
    c[79]!.volume = 300;
    const s = analyzeMomentum(c)!;
    expect(s.regime).toBe("bullish");
    expect(s.reasons.length).toBeGreaterThan(1);
  });
  it("downtrend is bearish and never BUY", () => {
    const s = analyzeMomentum(mk(Array.from({ length: 80 }, (_, i) => 100 * (1 - 0.003 * i))))!;
    expect(s.regime).toBe("bearish");
    expect(s.signal).not.toBe("BUY");
  });
});
