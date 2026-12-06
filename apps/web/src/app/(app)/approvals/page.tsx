"use client";

import { Fragment, useEffect, useState } from "react";
import { Badge, NotConnected, PageHeader, Panel } from "@/components/ui";
import { ago, useLive } from "@/lib/useLive";
import { connectSepolia, injectedWallet, sendCalls, type EvmCall } from "@/lib/evmWallet";
import { connectHedera, signAndExecuteSteps, walletConnectConfigured, type HederaStep } from "@/lib/hederaWallet";

type DecodedStep = {
  description: string; kind: string; transactionId?: string; to?: string; payer?: string; value?: string;
  maxFee?: string; memo?: string; calls: { fn: string; args: Record<string, string> }[]; error?: string;
};
type Check = { name: string; pass: boolean; detail: string };
type Proposal = {
  id: string; agentId: string; chain: string; venue: string; summary: Record<string, string>; status: string;
  expiresAt: number; createdAt: number; quotedAt: number; payloadHash: string; txPayload: string;
  decoded: { hashOk: boolean; steps: DecodedStep[] };
  risk: { phase: string; pass: boolean; checks: Check[] } | null;
};
type Resp = { connected: boolean; now?: number; proposals: Proposal[] };

const sideTone = (s?: string) => (s === "BUY" || s === "BUY_YES" ? "up" : s === "SELL" || s === "BUY_NO" ? "down" : "muted");
const statusTone = (s: string) => (s === "confirmed" ? "up" : s === "failed" || s === "invalidated" ? "down" : s === "pending_approval" ? "accent" : "muted");

function useNow() {
  const [now, setNow] = useState(0); // set on the client only (prerender has no clock)
  useEffect(() => {
    const tick = () => setNow(Math.floor(Date.now() / 1000));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function Step({ s, i }: { s: DecodedStep; i: number }) {
  return (
    <div className="rounded border border-line bg-panel-2 p-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="text-sm"><span className="text-muted">Step {i + 1}.</span> {s.description}</div>
        <Badge>{s.kind}</Badge>
      </div>
      {s.error && <div className="mt-2 text-xs text-down">{s.error}</div>}
      <dl className="mt-2 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-xs">
        {s.to && <><dt className="text-muted">Contract</dt><dd className="num break-all">{s.to}</dd></>}
        {s.payer && <><dt className="text-muted">Payer</dt><dd className="num">{s.payer}</dd></>}
        {s.value && <><dt className="text-muted">Value sent</dt><dd className="num">{s.value}</dd></>}
        {s.maxFee && <><dt className="text-muted">Max fee</dt><dd className="num">{s.maxFee}</dd></>}
        {s.transactionId && <><dt className="text-muted">Tx id</dt><dd className="num break-all">{s.transactionId}</dd></>}
        {s.memo && <><dt className="text-muted">Memo</dt><dd>{s.memo}</dd></>}
      </dl>
      {s.calls.map((c, j) => (
        <div key={j} className="mt-2 border-t border-line pt-2">
          <div className="text-xs font-medium num">{c.fn}()</div>
          <dl className="mt-1 grid grid-cols-[110px_1fr] gap-x-3 gap-y-0.5 text-xs">
            {Object.entries(c.args).map(([k, v]) => (<Fragment key={k}><dt className="text-muted">{k}</dt><dd className="num break-all">{v}</dd></Fragment>))}
          </dl>
        </div>
      ))}
    </div>
  );
}

async function sha256Hex(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

type SignState = { phase: "idle" | "working" | "done" | "error"; lines: string[]; explorerUrl?: string | null };

/** Approve (server re-check) -> wallet signs each exact approved step -> server verifies on-chain. */
function useSigner(p: Proposal) {
  const [st, setSt] = useState<SignState>({ phase: "idle", lines: [] });
  const log = (line: string, phase: SignState["phase"] = "working", explorerUrl?: string | null) =>
    setSt((s) => ({ phase, lines: [...s.lines, line], explorerUrl: explorerUrl ?? s.explorerUrl }));
  const post = async (path: string, body: unknown) => {
    const r = await fetch(`/api/proposals/${p.id}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return r.json();
  };
  const approve = async (wallet: string) => {
    const aj = (await post("approve", { wallet })) as { ok: boolean; checks?: Check[]; error?: string };
    if (!aj.ok) throw new Error(`Approval re-check failed: ${aj.error ?? aj.checks?.filter((c) => !c.pass).map((c) => c.detail).join(" ")}`);
    log("Re-check passed with a fresh quote. Confirm each step in your wallet.");
  };
  const run = async () => {
    setSt({ phase: "working", lines: [] });
    try {
      if ((await sha256Hex(p.txPayload)) !== p.payloadHash) throw new Error("Payload does not match its hash. Not signing.");
      let body: unknown;
      if (p.chain === "sepolia") {
        const w = injectedWallet();
        if (!w) throw new Error("No browser wallet found (install MetaMask or Rabby).");
        const account = await connectSepolia(w);
        log(`Connected ${account}`);
        await approve(account);
        const hashes = await sendCalls(w, account, JSON.parse(p.txPayload) as EvmCall[], (i, h) => log(`Step ${i + 1} sent: ${h.slice(0, 12)}…`));
        body = { txHashes: hashes };
      } else {
        const account = await connectHedera();
        log(`Connected ${account}`);
        await approve(account);
        const ids = await signAndExecuteSteps(account, JSON.parse(p.txPayload) as HederaStep[], (i, id, result) => log(`Step ${i + 1} ${result}: ${id}`));
        body = { transactionIds: ids };
      }
      log("Verifying on-chain…");
      const vj = (await post("submitted", body)) as { ok: boolean; detail: string; explorerUrl: string | null };
      log(vj.detail, vj.ok ? "done" : "error", vj.explorerUrl);
    } catch (e) {
      log((e as Error).message, "error");
    }
  };
  return { st, run };
}

function ProposalCard({ p, now }: { p: Proposal; now: number }) {
  const signer = useSigner(p);
  const left = p.expiresAt - now;
  const live = p.status === "pending_approval" && left > 0;
  const failed = p.risk?.checks.filter((c) => !c.pass) ?? [];
  const s = p.summary;
  return (
    <Panel
      title={`${p.agentId}.tradynt.eth · ${p.chain}`}
      right={<div className="flex gap-2 items-center">
        <Badge tone={sideTone(s.side) as never}>{s.side ?? "—"}</Badge>
        <Badge tone={statusTone(live ? p.status : p.status === "pending_approval" ? "expired" : p.status) as never}>{live ? `expires in ${left}s` : p.status === "pending_approval" ? "expired" : p.status.replace("_", " ")}</Badge>
      </div>}
    >
      <div className="grid lg:grid-cols-[1fr_1.4fr] gap-4">
        <div className="space-y-3 text-sm">
          <div className="text-xs text-muted">Agent&apos;s summary (for reference; check the decoded transaction)</div>
          <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1 text-xs">
            {Object.entries(s).filter(([k]) => !["router", "payer", "deadline"].includes(k)).map(([k, v]) => (
              <Fragment key={k}><dt className="text-muted">{k}</dt><dd className="num break-all">{v}</dd></Fragment>
            ))}
          </dl>
          <div className="text-xs">
            <span className="text-muted">Payload hash </span>
            <span className="num">{p.payloadHash.slice(0, 16)}…</span>{" "}
            {p.decoded.hashOk ? <Badge tone="up">matches bytes</Badge> : <Badge tone="down">MISMATCH, do not sign</Badge>}
          </div>
          <div>
            <div className="text-xs text-muted mb-1">Risk engine ({p.risk?.phase ?? "no record"})</div>
            {p.risk ? (
              <ul className="space-y-0.5 text-xs">
                {p.risk.checks.map((c) => (
                  <li key={c.name} className={c.pass ? "text-muted" : "text-down"}>{c.pass ? "✓" : "✗"} {c.detail}</li>
                ))}
              </ul>
            ) : <div className="text-xs text-down">No risk record.</div>}
            {failed.length > 0 && <div className="mt-1 text-xs text-down">{failed.length} check(s) failed.</div>}
          </div>
          <div className="text-xs text-muted">Proposed {ago(p.createdAt)} · quote {ago(p.quotedAt)}</div>
        </div>
        <div className="space-y-2">
          <div className="text-xs text-muted">Decoded from the unsigned transaction bytes</div>
          {p.decoded.steps.map((st, i) => <Step key={i} s={st} i={i} />)}
          {p.chain === "hedera-testnet" && !walletConnectConfigured() ? (
            <button disabled title="HashPack connects through WalletConnect" className="mt-2 w-full rounded border border-line px-3 py-2 text-sm text-muted cursor-not-allowed">
              Sign in HashPack (set NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID)
            </button>
          ) : (
            <button
              onClick={signer.run}
              disabled={!live || signer.st.phase === "working" || signer.st.phase === "done" || !p.decoded.hashOk}
              className="mt-2 w-full rounded border border-accent/50 bg-accent/10 px-3 py-2 text-sm text-accent disabled:cursor-not-allowed disabled:opacity-50"
            >
              {signer.st.phase === "working" ? "Waiting for wallet…" : signer.st.phase === "done" ? "Done"
                : p.chain === "hedera-testnet" ? "Approve and sign in HashPack" : "Approve and sign in browser wallet"}
            </button>
          )}
          {signer.st.lines.length > 0 && (
            <ul className={`mt-2 space-y-0.5 text-xs ${signer.st.phase === "error" ? "text-down" : signer.st.phase === "done" ? "text-up" : "text-muted"}`}>
              {signer.st.lines.map((l, i) => <li key={i}>{l}</li>)}
              {signer.st.explorerUrl && <li><a className="underline" href={signer.st.explorerUrl} target="_blank" rel="noreferrer">View on explorer</a></li>}
            </ul>
          )}
        </div>
      </div>
    </Panel>
  );
}

export default function ApprovalsPage() {
  const { data, error } = useLive<Resp>("/api/proposals", 5_000);
  const now = useNow();
  // Cards stay up while being signed (approved/submitted) so the signing log remains visible.
  const active = (p: Proposal) => p.status === "pending_approval" || p.status === "approved" || p.status === "submitted";
  const pending = data?.proposals.filter(active) ?? [];
  const history = data?.proposals.filter((p) => !active(p)) ?? [];

  return (
    <>
      <PageHeader title="Approvals" subtitle="Review the exact transaction, then sign it in your own wallet. Agents never sign." />
      {error && <div className="mb-4 rounded border border-down/40 bg-down/10 px-3 py-2 text-sm text-down">Data error: {error}</div>}

      {data && !data.connected ? (
        <Panel title="Pending">
          <NotConnected what="Approval queue" needs="Set DATABASE_URL (Supabase) so the web app can read the worker's proposals." />
        </Panel>
      ) : (
        <div className="space-y-4">
          {pending.length === 0 && (
            <Panel title="Pending">
              <div className="text-sm text-muted">{data ? "No trades waiting for approval." : "Loading…"}</div>
            </Panel>
          )}
          {pending.map((p) => <ProposalCard key={p.id} p={p} now={now} />)}
        </div>
      )}

      {history.length > 0 && (
        <Panel title="Recent" className="mt-4">
          <table className="w-full text-xs">
            <thead className="text-muted text-left"><tr><th className="py-1">When</th><th>Agent</th><th>Side</th><th>Asset</th><th>Size</th><th>Status</th></tr></thead>
            <tbody>
              {history.map((p) => (
                <tr key={p.id} className="border-t border-line">
                  <td className="py-1">{ago(p.createdAt)}</td>
                  <td>{p.agentId}</td>
                  <td><Badge tone={sideTone(p.summary.side) as never}>{p.summary.side}</Badge></td>
                  <td className="num">{p.summary.question ?? p.summary.asset}</td>
                  <td className="num">{p.summary.sizeUsd ? `$${p.summary.sizeUsd}` : p.summary.stake ?? p.summary.pay}</td>
                  <td><Badge tone={statusTone(p.status) as never}>{p.status.replace("_", " ")}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}

      <Panel title="How approval works" className="mt-4">
        <ol className="text-sm space-y-2 list-decimal pl-5">
          <li>An agent proposes a trade. The risk engine checks it; failing proposals never reach this page.</li>
          <li>The proposal stores the exact unsigned transaction and its hash. This page decodes those bytes, not a summary.</li>
          <li>When you approve, the risk checks run again with a fresh quote. If anything changed or expired, the proposal is cancelled.</li>
          <li>You sign in HashPack (Hedera) or your browser wallet (Sepolia). The receipt is verified independently, then logged to the Hedera audit topic.</li>
        </ol>
      </Panel>
    </>
  );
}
