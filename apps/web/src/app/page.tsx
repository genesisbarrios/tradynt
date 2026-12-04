"use client";

import Link from "next/link";
import { Badge, NotConnected, PageHeader, Panel, signalTone, Stat } from "@/components/ui";
import { ago, fmt, useLive } from "@/lib/useLive";
import type { MarketsResponse, MomentumResponse } from "@/lib/types";

const AGENTS = [
  { name: "momentum.tradynt.eth", role: "Momentum Trader", chain: "Hedera testnet" },
  { name: "news.tradynt.eth", role: "News Trader", chain: "Ethereum Sepolia" },
  { name: "risk.tradynt.eth", role: "Risk Engine", chain: "Shared" },
];

export default function Overview() {
  const mom = useLive<MomentumResponse>("/api/momentum", 60_000);
  const mk = useLive<MarketsResponse>("/api/markets", 120_000);
  const s = mom.data?.snapshot;

  return (
    <>
      <PageHeader title="Overview" subtitle="Live market state and agent status. Every trade needs your wallet signature." />

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-4">
        <Stat label="Portfolio value" value="—" hint="connect wallet" />
        <Stat label="Total P&L" value="—" hint="no trades yet" />
        <Stat label="Pending approvals" value="0" />
        <Stat label="Momentum signal" value={s?.signal ?? "—"} tone={s ? signalTone(s.signal) as never : undefined} hint={s ? `${s.regime.replace("_", " ")} · RSI ${fmt(s.rsi14, 1)}` : undefined} />
        <Stat label="Reference markets" value={mk.data ? mk.data.markets.length : "—"} hint="Polymarket, read-only" />
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        <Panel title="Agents" className="lg:col-span-2">
          <table className="w-full text-sm">
            <thead className="text-xs text-muted text-left">
              <tr className="border-b border-line"><th className="py-2 font-medium">Agent</th><th className="py-2 font-medium">Role</th><th className="py-2 font-medium">Network</th><th className="py-2 font-medium">ENS</th></tr>
            </thead>
            <tbody>
              {AGENTS.map((a) => (
                <tr key={a.name} className="border-b border-line/60">
                  <td className="py-2 num">{a.name}</td>
                  <td className="py-2">{a.role}</td>
                  <td className="py-2 text-muted">{a.chain}</td>
                  <td className="py-2"><Badge tone="warn">not registered yet</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        <Panel title="Market status">
          <div className="space-y-3 text-sm">
            <div className="flex justify-between"><span className="text-muted">SAUCE/HBAR</span><span className="num">{fmt(s?.price, 5)}</span></div>
            <div className="flex justify-between"><span className="text-muted">Regime</span>{s ? <Badge tone={signalTone(s.regime) as never}>{s.regime.replace("_", " ")}</Badge> : "—"}</div>
            <div className="flex justify-between"><span className="text-muted">Data</span><span className="text-xs">{mom.data ? `hourly · ${ago(mom.data.fetchedAt)}` : "loading"}</span></div>
            <Link href="/momentum" className="block text-xs text-accent pt-1">Open Momentum Trader →</Link>
          </div>
        </Panel>
      </div>

      <Panel title="Recent decisions" className="mt-4">
        <NotConnected what="Decision history" needs="Decisions are stored in Supabase and hashed to the Hedera audit topic." />
      </Panel>
    </>
  );
}
