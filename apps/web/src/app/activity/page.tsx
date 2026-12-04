"use client";

import { Badge, NotConnected, PageHeader, Panel } from "@/components/ui";
import { ago, useLive } from "@/lib/useLive";

type DecisionRow = { id: string; agentId: string; action: string; confidence: number | null; subject: string; model: string | null; createdAt: number };
const actionTone = (a: string) => (a.startsWith("BUY") ? "up" : a.startsWith("SELL") ? "down" : "muted");

export default function ActivityPage() {
  const { data, error } = useLive<{ connected: boolean; decisions: DecisionRow[] }>("/api/decisions", 15_000);
  return (
    <>
      <PageHeader title="Activity" subtitle="Agent decisions, risk results, approvals and transactions, with their Hedera audit records" />
      {error && <div className="mb-4 rounded border border-down/40 bg-down/10 px-3 py-2 text-sm text-down">Data error: {error}</div>}
      <Panel title="Agent decisions">
        {data && !data.connected ? (
          <NotConnected what="Decision log" needs="Set DATABASE_URL (Supabase); the worker writes every decision there, including HOLDs." />
        ) : !data ? <div className="text-sm text-muted">Loading…</div> : data.decisions.length === 0 ? (
          <div className="text-sm text-muted">No decisions yet. Start the worker.</div>
        ) : (
          <table className="w-full text-xs">
            <thead className="text-left text-muted"><tr><th className="py-1">When</th><th>Agent</th><th>Action</th><th>Subject</th><th>Confidence</th><th>Model</th></tr></thead>
            <tbody>
              {data.decisions.map((d) => (
                <tr key={d.id} className="border-t border-line">
                  <td className="py-1">{ago(d.createdAt)}</td>
                  <td>{d.agentId}.tradynt.eth</td>
                  <td><Badge tone={actionTone(d.action) as never}>{d.action}</Badge></td>
                  <td className="max-w-[420px] truncate">{d.subject}</td>
                  <td className="num">{d.confidence ?? "—"}</td>
                  <td className="text-muted">{d.model ?? "rules only"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="mt-2 text-xs text-muted">Open Decision Replay to rebuild any trade step by step.</div>
      </Panel>
      <Panel title="Audit trail (Hedera Consensus Service)" className="mt-4">
        <NotConnected what="Audit topic" needs="Created on your new Hedera testnet account (HEDERA_OPERATOR_ID / HEDERA_OPERATOR_KEY in .env)." />
      </Panel>
    </>
  );
}
