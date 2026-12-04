"use client";

import { useEffect, useRef } from "react";
import { CandlestickSeries, ColorType, createChart, LineSeries, type IChartApi, type UTCTimestamp } from "lightweight-charts";

type Point = { time: number; value: number };
type Candle = { time: number; open: number; high: number; low: number; close: number };

/** Candles + EMA20/EMA50 in the main pane, RSI14 in a second pane. */
export function PriceChart({ candles, ema20, ema50, rsi14 }: { candles: Candle[]; ema20: Point[]; ema50: Point[]; rsi14: Point[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    const chart = createChart(ref.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#12151a" }, textColor: "#8a929c", panes: { separatorColor: "#232830" } },
      grid: { vertLines: { color: "#1a1e24" }, horzLines: { color: "#1a1e24" } },
      rightPriceScale: { borderColor: "#232830" },
      timeScale: { borderColor: "#232830", timeVisible: true },
    });
    chartRef.current = chart;
    return () => { chart.remove(); chartRef.current = null; };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const t = (x: number) => x as UTCTimestamp;
    const price = chart.addSeries(CandlestickSeries, {
      upColor: "#22c55e", downColor: "#ef4444", wickUpColor: "#22c55e", wickDownColor: "#ef4444", borderVisible: false,
      priceFormat: { type: "price", precision: 5, minMove: 0.00001 },
    });
    price.setData(candles.map((c) => ({ ...c, time: t(c.time) })));
    const l20 = chart.addSeries(LineSeries, { color: "#60a5fa", lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
    l20.setData(ema20.map((p) => ({ ...p, time: t(p.time) })));
    const l50 = chart.addSeries(LineSeries, { color: "#f59e0b", lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
    l50.setData(ema50.map((p) => ({ ...p, time: t(p.time) })));
    const r = chart.addSeries(LineSeries, { color: "#a78bfa", lineWidth: 1, priceLineVisible: false }, 1);
    r.setData(rsi14.map((p) => ({ ...p, time: t(p.time) })));
    r.createPriceLine({ price: 70, color: "#ef444466", lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: "" });
    r.createPriceLine({ price: 30, color: "#22c55e66", lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: "" });
    chart.panes()[1]?.setHeight(110);
    chart.timeScale().fitContent();
    return () => {
      for (const s of [price, l20, l50, r]) chart.removeSeries(s);
    };
  }, [candles, ema20, ema50, rsi14]);

  return <div ref={ref} className="h-[440px] w-full" />;
}
