"use client";

import { useMemo, useState } from "react";
import { SEPOLIA } from "@tradynt/shared";
import { Badge, NotConnected, Panel } from "@/components/ui";
import { ago, useLive } from "@/lib/useLive";

type Agent = { id: string; name: string; role: string; network: string; description: string; capabilities: string[]; supportedChains: string[]; paymentAssets: string[] };
type View = {
  agent: Agent; resolved: boolean; resolver: string | null; addr: string | null;
  records: Record<string, string | null>;
  status: { state: string; lastTick: number; lastAction: string | null; updatedAt: number } | null;
  consent: { ok: boolean; detail: string; wallet: string | null };
};
type Snapshot = {
  connected: boolean; parentName: string; error?: string; readAt: number;
  parent: { registered: boolean; owner: string | null; expiry: number | null; subregistry: string | null; resolver: string | null } | null;
  agents: View[];
  probes: { from: string; target: string; allowed: boolean; detail: string }[];
};

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const Addr = ({ a }: { a: string }) => (
  <a className="num hover:text-accent" href={`${SEPOLIA.explorer}/address/${a}`} target="_blank" rel="noreferrer">{short(a)}</a>
);
const parseList = (v: string | null | undefined, fallback: string[]) => {
  try {
    return v ? (JSON.parse(v) as string[]) : fallback;
  } catch {
    return fallback;
  }
};

export function useEns() {
  return useLive<Snapshot>("/api/ens", 30_000);
}

function Unavailable({ snap, error }: { snap: Snapshot | null; error: string | null }) {
  if (error && !snap) return <p className="text-sm text-down">Couldn&apos;t load ENS data: {error}</p>;
  if (!snap) return <p className="text-sm text-muted">Resolving names on Sepolia…</p>;
  if (!snap.connected) return <NotConnected what="Agent directory" needs="Set SEPOLIA_RPC_URL so names can be resolved from Sepolia." />;
  if (snap.error) return <p className="text-sm text-down">Sepolia read failed: {snap.error}</p>;
  return null;
}

export function EnsDirectory() {
  const { data: snap, error } = useEns();
  const [cap, setCap] = useState<string>("all");
  const views = useMemo(() => snap?.agents ?? [], [snap]);
  const caps = useMemo(() => [...new Set(views.flatMap((v) => parseList(v.records["agent.capabilities"], v.agent.capabilities)))].sort(), [views]);
  const blocked = Unavailable({ snap, error });
  if (blocked) return blocked;
  const shown = cap === "all" ? views : views.filter((v) => parseList(v.records["agent.capabilities"], v.agent.capabilities).includes(cap));

  return (
    <>
      <div className="flex items-center gap-2 mb-3 text-xs">
        <span className="text-muted">Capability</span>
        <select className="bg-panel border border-line rounded px-2 py-1" value={cap} onChange={(e) => setCap(e.target.value)}>
          <option value="all">all</option>
          {caps.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <span className="text-muted ml-auto">Resolved via ENSv2 Universal Resolver · {ago(Math.floor(snap!.readAt / 1000))}</span>
      </div>
      <div className="grid lg:grid-cols-3 gap-4">
        {shown.map((v) => {
          const r = v.records;
          const capsList = parseList(r["agent.capabilities"], v.agent.capabilities);
          const chains = parseList(r["agent.supportedChains"], v.agent.supportedChains);
          return (
            <Panel key={v.agent.name} title={v.agent.role} right={v.resolved ? <Badge tone="up">resolves on Sepolia</Badge> : <Badge tone="warn">not registered</Badge>}>
              <div className="num text-sm mb-2">{v.agent.name}</div>
              <p className="text-sm text-muted leading-snug mb-3">{r.description ?? v.agent.description}</p>
              <dl className="text-xs space-y-1.5 mb-3">
                <div className="flex justify-between gap-2"><dt className="text-muted">Network</dt><dd>{v.agent.network}</dd></div>
                <div className="flex justify-between gap-2"><dt className="text-muted">Chains</dt><dd className="num">{chains.join(", ")}</dd></div>
                {v.resolver && <div className="flex justify-between gap-2"><dt className="text-muted">Resolver</dt><dd><Addr a={v.resolver} /></dd></div>}
                <div className="flex justify-between gap-2">
                  <dt className="text-muted">Wallet</dt>
                  <dd>{v.consent.ok && v.addr ? <span className="flex items-center gap-1.5"><Addr a={v.addr} /><Badge tone="up">consent verified</Badge></span> : v.addr ? <span className="flex items-center gap-1.5"><Addr a={v.addr} /><Badge tone="warn">unverified</Badge></span> : <span className="text-muted">none</span>}</dd>
                </div>
                {v.resolved && <div className="flex justify-between gap-2"><dt className="text-muted">Status</dt><dd>{v.status ? `${v.status.state}${v.status.lastTick ? ` · tick ${ago(v.status.lastTick)}` : ""}` : "—"}</dd></div>}
                {v.status?.lastAction && <div className="text-muted leading-snug">{v.status.lastAction}</div>}
              </dl>
              {v.resolved && !v.consent.ok && v.agent.id !== "risk" && <p className="text-xs text-warn mb-2">{v.consent.detail}</p>}
              <div className="text-xs text-muted mb-1">Capabilities</div>
              <div className="flex flex-wrap gap-1 mb-3">{capsList.map((c) => <Badge key={c}>{c}</Badge>)}</div>
              <a className="text-xs hover:text-accent" href={`/api/agents/${v.agent.name}/agent-card`} target="_blank" rel="noreferrer">A2A agent card →</a>
            </Panel>
          );
        })}
      </div>
    </>
  );
}

/** Enhanced Access Control: each agent key may write agent.status only on its own resolver. Simulated with eth_call. */
export function EnsPermissions() {
  const { data: snap, error } = useEns();
  const blocked = Unavailable({ snap, error });
  if (blocked) return blocked;
  const s = snap!;
  return (
    <>
      <dl className="text-xs space-y-1.5 mb-4">
        <div className="flex justify-between gap-3"><dt className="text-muted">{s.parentName}</dt><dd>{s.parent?.registered ? <span>owner {s.parent.owner && <Addr a={s.parent.owner} />} · expires {new Date(s.parent.expiry! * 1000).toISOString().slice(0, 10)}</span> : <Badge tone="warn">not registered</Badge>}</dd></div>
        {s.parent?.subregistry && <div className="flex justify-between gap-3"><dt className="text-muted">Subname registry</dt><dd><Addr a={s.parent.subregistry} /></dd></div>}
      </dl>
      {s.probes.length === 0 ? (
        <p className="text-sm text-muted">No agent wallets published yet. Once the agent subnames have an address record, this shows each key trying to write agent.status on every agent&apos;s resolver.</p>
      ) : (
        <table className="w-full text-xs">
          <thead><tr className="text-muted text-left"><th className="py-1">Agent key</th><th>Writes agent.status on</th><th>Result (eth_call)</th></tr></thead>
          <tbody>
            {s.probes.map((p) => (
              <tr key={`${p.from}-${p.target}`} className="border-t border-line">
                <td className="py-1.5 num">{p.from}</td>
                <td className="num">{p.target}</td>
                <td>{p.allowed ? <Badge tone="up">allowed</Badge> : <span className="flex items-center gap-1.5"><Badge tone="down">reverts</Badge><span className="text-muted">{p.detail}</span></span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
