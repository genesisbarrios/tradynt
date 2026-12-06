"use client";

import { useState } from "react";
import { killSwitchMessage } from "@tradynt/shared";
import { Badge, NotConnected, Panel } from "@/components/ui";
import { injectedWallet } from "@/lib/evmWallet";
import { ago, useLive } from "@/lib/useLive";

type Check = { name: string; pass: boolean; detail: string };
type RiskData = {
  connected: boolean;
  ownerAddress: string | null;
  killSwitch: { active: boolean; reason: string | null; updatedAt: number | null } | null;
  checks: { decisionId: string; agentId: string; action: string; subject: string; phase: string; pass: boolean; checks: Check[]; createdAt: number }[];
};

function KillSwitch({ data, reload }: { data: RiskData; reload: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const ks = data.killSwitch!;
  const next = !ks.active;

  const submit = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const w = injectedWallet();
      if (!w) throw new Error("No browser wallet found. Install MetaMask or Rabby.");
      const [account] = (await w.request({ method: "eth_requestAccounts" })) as string[];
      if (!account) throw new Error("No account selected in the wallet");
      if (data.ownerAddress && account.toLowerCase() !== data.ownerAddress.toLowerCase()) {
        throw new Error(`Switch your wallet to the owner account ${data.ownerAddress}`);
      }
      const issuedAt = Math.floor(Date.now() / 1000);
      const signature = (await w.request({ method: "personal_sign", params: [killSwitchMessage(next, reason, issuedAt), account] })) as string;
      const res = await fetch("/api/risk/kill-switch", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ active: next, reason, issuedAt, signature }),
      });
      const j = (await res.json()) as { ok: boolean; error?: string };
      if (!j.ok) throw new Error(j.error ?? `Request failed (${res.status})`);
      setMsg({ ok: true, text: next ? "Trading stopped." : "Trading resumed." });
      setReason("");
      reload();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-center gap-2">
        {ks.active ? <Badge tone="down">STOPPED</Badge> : <Badge tone="up">Trading allowed</Badge>}
        {ks.updatedAt && <span className="text-xs text-muted">changed {ago(ks.updatedAt)}</span>}
      </div>
      {ks.reason && <div className="text-xs text-muted">Reason: {ks.reason}</div>}
      <p className="text-xs text-muted leading-snug">
        While stopped, agents propose nothing and pending proposals can&apos;t be approved. Changing it needs a signature from the owner wallet
        {data.ownerAddress ? <> (<span className="num">{data.ownerAddress.slice(0, 6)}…{data.ownerAddress.slice(-4)}</span>)</> : null}.
      </p>
      {data.ownerAddress ? (
        <div className="flex gap-2">
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Reason (optional)"
            className="flex-1 rounded border border-line bg-panel-2 px-2 py-1.5 text-xs" />
          <button onClick={submit} disabled={busy}
            className={`rounded px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${next ? "bg-down text-white" : "bg-up text-black"}`}>
            {busy ? "Waiting for wallet…" : next ? "Stop all trading" : "Resume trading"}
          </button>
        </div>
      ) : (
        <div className="text-xs text-down">Set SEPOLIA_USER_ADDRESS to the owner wallet to enable this control.</div>
      )}
      {msg && <div className={`text-xs ${msg.ok ? "text-up" : "text-down"}`}>{msg.text}</div>}
    </div>
  );
}

export function RiskLive() {
  const [nonce, setNonce] = useState(0);
  const { data, error } = useLive<RiskData>(`/api/risk?n=${nonce}`, 15_000);
  const reload = () => setNonce((n) => n + 1);

  return (
    <div className="space-y-4">
      <Panel title="Emergency stop">
        {error && <div className="mb-2 text-xs text-down">Data error: {error}</div>}
        {!data ? <div className="text-sm text-muted">Loading…</div>
          : !data.connected ? <NotConnected what="Kill switch" needs="Set DATABASE_URL (Supabase). The stop is stored in the kill_switch table and checked when a trade is proposed and again at approval." />
          : <KillSwitch data={data} reload={reload} />}
      </Panel>
      <Panel title="Recent risk checks">
        {!data ? <div className="text-sm text-muted">Loading…</div>
          : !data.connected ? <NotConnected what="Risk check log" needs="Set DATABASE_URL (Supabase). Every evaluation is saved with all checks and the config used." />
          : data.checks.length === 0 ? <div className="text-sm text-muted">No risk checks yet. They appear when an agent proposes a trade.</div>
          : (
            <ul className="-mx-1 max-h-[60vh] divide-y divide-line overflow-auto text-xs">
              {data.checks.map((c, i) => {
                const failed = c.checks.filter((x) => !x.pass);
                return (
                  <li key={`${c.decisionId}-${c.phase}-${i}`} className="px-1 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge tone={c.pass ? "up" : "down"}>{c.pass ? "pass" : "blocked"}</Badge>
                        <span>{c.agentId} · {c.action} · {c.subject}</span>
                      </div>
                      <span className="text-muted">{c.phase} · {ago(c.createdAt)}</span>
                    </div>
                    {failed.length > 0 && <ul className="mt-1 text-down">{failed.map((f) => <li key={f.name}>✗ {f.detail}</li>)}</ul>}
                    <a className="mt-1 inline-block text-muted underline hover:text-accent" href={`/replay?d=${c.decisionId}`}>replay</a>
                  </li>
                );
              })}
            </ul>
          )}
      </Panel>
    </div>
  );
}
