"use client";

import { Suspense, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { Badge, NotConnected, PageHeader, Panel } from "@/components/ui";
import { ago, useLive } from "@/lib/useLive";

type DecisionRow = { id: string; agentId: string; action: string; confidence: number | null; subject: string; model: string | null; createdAt: number };
type Check = { name: string; pass: boolean; detail: string };
type Replay = {
  decision: DecisionRow & { inputs: Record<string, unknown>; inputsHash: string; inputsHashRecomputed: string; inputsHashOk: boolean; analysis: unknown };
  risks: { phase: string; pass: boolean; checks: Check[]; createdAt: number }[];
  proposals: { id: string; chain: string; venue: string; summary: Record<string, string>; status: string; payloadHash: string; createdAt: number;
    decoded: { hashOk: boolean; steps: { description: string; kind: string; calls: { fn: string; args: Record<string, string> }[] }[] } }[];
  approvals: { proposalId: string; wallet: string; payloadHash: string; approvedAt: number }[];
  executions: { proposalId: string; txId: string; status: string; explorerUrl: string | null; submittedAt: number; confirmedAt: number | null; receipt: unknown }[];
  audit: { type: string; refId: string; payloadHash: string; localOk: boolean; hcsTopic: string | null; hcsSeq: number | null; hcsError: string | null; createdAt: number;
    hedera: { ok: boolean; detail: string; consensusTimestamp: string | null; url: string } | null }[];
};

const actionTone = (a: string) => (a.startsWith("BUY") ? "up" : a.startsWith("SELL") ? "down" : "muted");
const fmtTime = (s: number) => new Date(s * 1000).toISOString().replace("T", " ").slice(0, 19) + "Z";

function Stage({ n, title, ok, children }: { n: number; title: string; ok?: boolean | null; children: ReactNode }) {
  return (
    <div className="relative border-l border-line pl-5 pb-5">
      <span className={`absolute -left-[9px] top-0 grid h-4 w-4 place-items-center rounded-full border text-[9px] ${ok === false ? "border-down text-down" : ok ? "border-up text-up" : "border-line text-muted"} bg-panel`}>{n}</span>
      <div className="flex items-center gap-2 text-sm font-medium">{title}</div>
      <div className="mt-1.5 text-xs">{children}</div>
    </div>
  );
}

const Json = ({ v }: { v: unknown }) => (
  <pre className="max-h-64 overflow-auto rounded border border-line bg-panel-2 p-2 text-[11px] leading-snug">{JSON.stringify(v, null, 2)}</pre>
);

function ReplayView({ id }: { id: string }) {
  const { data, error } = useLive<Replay>(`/api/replay/${id}`, 15_000);
  if (error) return <div className="text-sm text-down">Could not load: {error}</div>;
  if (!data) return <div className="text-sm text-muted">Loading…</div>;
  const d = data.decision;
  const inputs = d.inputs as Record<string, unknown>;
  const analysis = d.analysis as Record<string, unknown> | null;
  const propose = data.risks.filter((r) => r.phase === "propose");
  const approve = data.risks.filter((r) => r.phase === "approve");
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={actionTone(d.action) as never}>{d.action}</Badge>
        <span>{d.agentId}.tradynt.eth</span>
        <span className="text-muted">· {d.subject} · {fmtTime(d.createdAt)}</span>
      </div>

      <Stage n={1} title="Market data and inputs" ok={d.inputsHashOk}>
        <div className="mb-1">
          Inputs hash <span className="num">{d.inputsHash.slice(0, 16)}…</span>{" "}
          {d.inputsHashOk ? <Badge tone="up">recomputed, matches</Badge> : <Badge tone="down">does not match stored data</Badge>}{" "}
          {(() => {
            const e = data.audit.find((x) => x.type === "decision");
            return e?.hedera ? (e.hedera.ok ? <Badge tone="up">anchored on Hedera</Badge> : <Badge tone="down">Hedera check failed</Badge>) : <Badge>not anchored on Hedera</Badge>;
          })()}
        </div>
        <Json v={inputs} />
      </Stage>

      <Stage n={2} title="AI analysis" ok={analysis ? true : null}>
        {analysis ? <><div className="mb-1 text-muted">Model {d.model} · confidence {d.confidence ?? "—"}</div><Json v={analysis} /></> : <div className="text-muted">No LLM analysis recorded (none configured, or the rules said HOLD).</div>}
      </Stage>

      <Stage n={3} title={`Signal: ${d.action}`} ok={null}>
        <div className="text-muted">{d.action === "HOLD" ? "No trade. The record above shows why." : "Trade proposed for risk review."}</div>
      </Stage>

      <Stage n={4} title="Risk checks (at proposal)" ok={propose.length ? propose.every((r) => r.pass) : null}>
        {propose.length === 0 ? <div className="text-muted">Not reached.</div> : propose.map((r, i) => (
          <ul key={i} className="space-y-0.5">{r.checks.map((c) => <li key={c.name} className={c.pass ? "text-muted" : "text-down"}>{c.pass ? "✓" : "✗"} {c.detail}</li>)}</ul>
        ))}
      </Stage>

      <Stage n={5} title="Proposed transaction" ok={data.proposals.length ? data.proposals.every((p) => p.decoded.hashOk) : null}>
        {data.proposals.length === 0 ? <div className="text-muted">None.</div> : data.proposals.map((p) => (
          <div key={p.id} className="mb-2">
            <div>{p.venue} · {p.chain} · <span className="num">{p.payloadHash.slice(0, 16)}…</span> {p.decoded.hashOk ? <Badge tone="up">bytes match</Badge> : <Badge tone="down">bytes changed</Badge>} <Badge>{p.status.replace("_", " ")}</Badge></div>
            <ul className="mt-1 text-muted">{p.decoded.steps.map((s, i) => <li key={i}>{i + 1}. {s.description} ({s.calls.map((c) => c.fn).join(" → ")})</li>)}</ul>
          </div>
        ))}
      </Stage>

      <Stage n={6} title="Human approval" ok={approve.length ? approve.at(-1)!.pass : null}>
        {data.approvals.length === 0 && approve.length === 0 ? <div className="text-muted">Not approved.</div> : (
          <>
            {data.approvals.map((a) => <div key={a.proposalId}>Approved by <span className="num">{a.wallet}</span> at {fmtTime(a.approvedAt)} for payload <span className="num">{a.payloadHash.slice(0, 16)}…</span></div>)}
            {approve.map((r, i) => (
              <div key={i} className="mt-1">
                <span className={r.pass ? "text-up" : "text-down"}>{r.pass ? "Re-check passed" : "Re-check failed"}</span>{" "}
                <span className="text-muted">{fmtTime(r.createdAt)}</span>
                {!r.pass && <ul>{r.checks.filter((c) => !c.pass).map((c) => <li key={c.name} className="text-down">✗ {c.detail}</li>)}</ul>}
              </div>
            ))}
          </>
        )}
      </Stage>

      <Stage n={7} title="Transaction and outcome" ok={data.executions.length ? data.executions.every((e) => e.status === "confirmed") : null}>
        {data.executions.length === 0 ? <div className="text-muted">Not submitted.</div> : data.executions.map((e) => (
          <div key={e.proposalId}>
            <Badge tone={e.status === "confirmed" ? "up" : e.status === "failed" ? "down" : "muted"}>{e.status}</Badge>{" "}
            <span className="num break-all">{e.txId}</span>{" "}
            {e.explorerUrl && <a className="underline text-accent" href={e.explorerUrl} target="_blank" rel="noreferrer">explorer</a>}
            <div className="text-muted">submitted {fmtTime(e.submittedAt)}{e.confirmedAt ? ` · verified ${fmtTime(e.confirmedAt)}` : ""}</div>
          </div>
        ))}
      </Stage>
      <Stage n={8} title="Audit trail" ok={data.audit.length ? data.audit.every((e) => e.localOk && (e.hedera ? e.hedera.ok : true)) : null}>
        {data.audit.length === 0 ? <div className="text-muted">No audit records (written before auditing was enabled).</div> : (
          <table className="w-full">
            <thead className="text-left text-muted"><tr><th className="py-0.5">Record</th><th>Hash</th><th>Stored data</th><th>Hedera</th></tr></thead>
            <tbody>
              {data.audit.map((e, i) => (
                <tr key={i} className="border-t border-line align-top">
                  <td className="py-1">{e.type.replace("_", " ")}</td>
                  <td className="num">{e.payloadHash.slice(0, 12)}…</td>
                  <td>{e.localOk ? <span className="text-up">✓ matches</span> : <span className="text-down">✗ changed</span>}</td>
                  <td>
                    {e.hedera ? (
                      <a href={e.hedera.url} target="_blank" rel="noreferrer" className={e.hedera.ok ? "text-up underline" : "text-down underline"} title={e.hedera.detail}>
                        {e.hedera.ok ? "✓" : "✗"} {e.hcsTopic} #{e.hcsSeq}
                      </a>
                    ) : e.hcsError ? <span className="text-down" title={e.hcsError}>publish failed</span> : <span className="text-muted">not published (no audit topic configured)</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Stage>
    </div>
  );
}

function Replay() {
  const { data, error } = useLive<{ connected: boolean; decisions: DecisionRow[] }>("/api/decisions", 30_000);
  // Deep link from the Risk Center: /replay?d=<decision id>
  const linked = useSearchParams().get("d");
  const [sel, setSel] = useState<string | null>(linked && /^[0-9a-f-]{36}$/i.test(linked) ? linked : null);
  const [tradesOnly, setTradesOnly] = useState(true);
  const list = (data?.decisions ?? []).filter((d) => !tradesOnly || d.action !== "HOLD");
  const selected = sel ?? list[0]?.id ?? null;

  return (
    <>
      <PageHeader title="Decision Replay" subtitle="Rebuild any trade step by step and verify each record against its hash" />
      {error && <div className="mb-4 rounded border border-down/40 bg-down/10 px-3 py-2 text-sm text-down">Data error: {error}</div>}
      {data && !data.connected ? (
        <Panel title="Decisions"><NotConnected what="Replay" needs="Set DATABASE_URL (Supabase) so decisions can be read." /></Panel>
      ) : (
        <div className="grid lg:grid-cols-[320px_1fr] gap-4">
          <Panel title="Decisions" right={
            <label className="flex items-center gap-1 text-xs text-muted"><input type="checkbox" checked={tradesOnly} onChange={(e) => setTradesOnly(e.target.checked)} /> trades only</label>
          }>
            {list.length === 0 ? <div className="text-sm text-muted">{data ? "No decisions yet." : "Loading…"}</div> : (
              <ul className="-mx-2 max-h-[70vh] overflow-auto">
                {list.map((d) => (
                  <li key={d.id}>
                    <button onClick={() => setSel(d.id)} className={`w-full rounded px-2 py-1.5 text-left text-xs ${selected === d.id ? "bg-panel-2" : "hover:bg-panel-2"}`}>
                      <div className="flex items-center justify-between gap-2"><Badge tone={actionTone(d.action) as never}>{d.action}</Badge><span className="text-muted">{ago(d.createdAt)}</span></div>
                      <div className="mt-0.5 truncate">{d.agentId} · {d.subject}</div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Replay">{selected ? <ReplayView key={selected} id={selected} /> : <div className="text-sm text-muted">Pick a decision.</div>}</Panel>
        </div>
      )}
    </>
  );
}

export default function ReplayPage() {
  return <Suspense><Replay /></Suspense>;
}
