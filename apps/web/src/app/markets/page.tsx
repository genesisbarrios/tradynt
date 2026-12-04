"use client";

import { Badge, PageHeader, Panel } from "@/components/ui";
import { ago, useLive } from "@/lib/useLive";

type PoolsResponse = {
  fetchedAt: number;
  pools: { id: number; fee: number; liquidity: string; tokenA: { id: string; symbol: string }; tokenB: { id: string; symbol: string } }[];
};

export default function MarketsPage() {
  const { data, error } = useLive<PoolsResponse>("/api/pools", 120_000);
  return (
    <>
      <PageHeader title="Markets" subtitle="Venues the agents can execute on" right={data && <span className="text-xs text-muted">updated {ago(data.fetchedAt)}</span>} />
      {error && <div className="mb-4 rounded border border-down/40 bg-down/10 px-3 py-2 text-sm text-down">Data error: {error}</div>}
      <Panel title="SaucerSwap V2 · Hedera testnet" right={<Badge tone="accent">live</Badge>}>
        {!data ? <div className="text-sm text-muted">Loading…</div> : (
          <table className="w-full text-sm">
            <thead className="text-xs text-muted text-left">
              <tr className="border-b border-line"><th className="py-2 font-medium">Pool</th><th className="py-2 font-medium">Pair</th><th className="py-2 font-medium">Token IDs</th><th className="py-2 font-medium text-right">Fee</th></tr>
            </thead>
            <tbody>
              {data.pools.map((p) => (
                <tr key={p.id} className="border-b border-line/60">
                  <td className="py-2 num">#{p.id}</td>
                  <td className="py-2">{p.tokenA.symbol.trim()} / {p.tokenB.symbol.trim()}</td>
                  <td className="py-2 num text-xs text-muted">{p.tokenA.id} · {p.tokenB.id}</td>
                  <td className="py-2 num text-right">{p.fee / 10_000}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="text-xs text-muted mt-3">Only pools with liquidity are listed. The Momentum Trader&apos;s allowlist is HBAR/SAUCE (pool #1).</p>
      </Panel>
    </>
  );
}
