"use client";

import { PriceChart } from "@/components/PriceChart";
import { Badge, NotConnected, PageHeader, Panel, signalTone, Stat } from "@/components/ui";
import { ago, fmt, useLive } from "@/lib/useLive";
import type { MomentumResponse } from "@/lib/types";

type DecisionsResponse = {
  connected: boolean;
  decisions: { id: string; action: string; model: string | null; createdAt: number; analysis: { recommendation: string; confidence: number; explanation: string; invalidation?: string } | null }[];
};

export default function MomentumPage() {
  const { data, error } = useLive<MomentumResponse>("/api/momentum", 60_000);
  const s = data?.snapshot;
  const q = data?.testnetQuote;
  const decisions = useLive<DecisionsResponse>("/api/decisions?agent=momentum", 60_000);
  const latest = decisions.data?.decisions.find((d) => d.analysis);

  return (
    <>
      <PageHeader
        title="Momentum Trader"
        subtitle="momentum.tradynt.eth · SAUCE/HBAR · signals from SaucerSwap mainnet hourly candles, trades on Hedera testnet"
        right={data && <span className="text-xs text-muted">updated {ago(data.fetchedAt)}</span>}
      />
      {error && <div className="mb-4 rounded border border-down/40 bg-down/10 px-3 py-2 text-sm text-down">Data error: {error}</div>}

      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3 mb-4">
        <Stat label="Price (HBAR per SAUCE)" value={fmt(s?.price, 5)} />
        <Stat label="Regime" value={s?.regime.replace("_", " ") ?? "—"} tone={s ? signalTone(s.regime) as never : undefined} />
        <Stat label="Signal" value={s?.signal ?? "—"} tone={s ? signalTone(s.signal) as never : undefined} />
        <Stat label="RSI 14" value={fmt(s?.rsi14, 1)} tone={s && s.rsi14 > 70 ? "warn" : undefined} />
        <Stat label="EMA20 vs EMA50" value={s ? `${s.emaSpreadPct >= 0 ? "+" : ""}${fmt(s.emaSpreadPct, 2)}%` : "—"} tone={s ? (s.emaSpreadPct >= 0 ? "up" : "down") : undefined} />
        <Stat label="Volume ratio" value={s?.volumeRatio != null ? `${fmt(s.volumeRatio, 2)}×` : "—"} hint="last hour vs 20h average" />
      </div>

      <Panel title="SAUCE/HBAR · 1h" className="mb-4" right={<span className="text-xs text-muted"><span className="text-accent">EMA20</span> · <span className="text-warn">EMA50</span> · <span className="text-[#a78bfa]">RSI14</span></span>}>
        {data ? <PriceChart candles={data.candles} ema20={data.ema20} ema50={data.ema50} rsi14={data.rsi14} /> : <div className="h-[440px] grid place-items-center text-sm text-muted">Loading live candles…</div>}
      </Panel>

      <div className="grid lg:grid-cols-3 gap-4">
        <Panel title="Why this signal (rules)">
          {s ? (
            <ul className="space-y-2 text-sm">
              {s.reasons.map((r, i) => <li key={i} className="leading-snug">• {r}</li>)}
              <li className="text-muted text-xs pt-1">ATR14 {fmt(s.atrPct, 3)}% of price · EMA20 slope {fmt(s.ema20Slope, 3)}%</li>
            </ul>
          ) : <div className="text-sm text-muted">Not enough candles yet.</div>}
        </Panel>

        <Panel title="Execution venue (testnet)">
          <div className="text-sm space-y-2">
            <div className="text-muted">{data?.executionVenue ?? "—"}</div>
            {q && "amountOutSauce" in q ? (
              <div>
                <div className="num text-lg">1 HBAR → {fmt(q.amountOutSauce, 4)} SAUCE</div>
                <div className="text-xs text-muted">live QuoterV2 quote · {ago(q.quotedAt)}</div>
              </div>
            ) : q && "error" in q ? <div className="text-down text-xs">{q.error}</div> : null}
            <div className="text-xs text-muted pt-2">Mainnet liquidity (signal source): ${fmt(data?.liquidityUsd, 0)}</div>
          </div>
        </Panel>

        <Panel title="AI analysis" right={latest ? <Badge tone={latest.model?.includes("no AI") ? "warn" : "accent"}>{latest.model ?? "—"}</Badge> : <Badge>Claude</Badge>}>
          {!decisions.data?.connected ? (
            <NotConnected what="AI analysis" needs="The worker stores each analysis in the database; set DATABASE_URL for the web app and the worker." />
          ) : !latest ? (
            <p className="text-sm text-muted">No analysis yet. The worker asks for one only when the rules signal BUY or SELL; on HOLD there is nothing to analyze.</p>
          ) : (
            <div className="text-sm space-y-2">
              <div className="flex items-center gap-2">
                <Badge tone={signalTone(latest.analysis!.recommendation) as never}>{latest.analysis!.recommendation}</Badge>
                <span className="text-muted text-xs">confidence {latest.analysis!.confidence} · {ago(latest.createdAt)}</span>
              </div>
              <p className="leading-snug">{latest.analysis!.explanation}</p>
              {latest.analysis!.invalidation && <p className="text-xs text-muted">Invalidation: {latest.analysis!.invalidation}</p>}
            </div>
          )}
        </Panel>
      </div>

      <Panel title="Trade proposals" className="mt-4">
        <NotConnected what="Proposals" needs="Proposals are created by the agent worker and stored in Supabase; each one goes to Approvals for your HashPack signature." />
      </Panel>
    </>
  );
}
