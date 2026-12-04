import type { Client } from "@hiero-ledger/sdk";
import { hashPayload, publishAudit, type AuditType } from "@tradynt/audit";
import type { ApprovalRecord, AuditEventRecord, DecisionRecord, ExecutionRecord, ProposalRecord, RiskRecord, Store } from "./store";

// Audit trail as a Store decorator: every decision, risk result, proposal, approval and execution
// that is saved is also recorded in audit_events with the canonical hash of its payload, and (when
// an operator account is configured) published to the Hedera audit topic. Agents don't change.
//
// Publishing never blocks or fails a write; a failure is kept in hcs_error and shows in Replay as
// "not anchored".

export type AuditPublisher = {
  topicId: string;
  publish(e: { type: AuditType; agent: string; ref: string; payload: unknown; chain?: string; tx?: string }): Promise<{ sequence: number; txId: string }>;
};

export function hcsPublisher(client: Client, topicId: string): AuditPublisher {
  return { topicId, publish: async (e) => publishAudit(client, topicId, e) };
}

const ens = (agentId: string | null) => (agentId ? `${agentId}.tradynt.eth` : "tradynt.eth");

type Entry = { type: AuditEventRecord["type"]; agentId: string | null; ref: string; payload: unknown; chain?: string; tx?: string };

/** What gets hashed for each record. Large/derived fields are bound by their own hashes. */
export function auditEntry(method: string, arg: unknown): Entry | null {
  switch (method) {
    case "saveDecision": {
      const d = arg as DecisionRecord;
      return {
        type: "decision", agentId: d.agentId, ref: d.id,
        payload: { id: d.id, agentId: d.agentId, action: d.action, confidence: d.confidence, subject: d.subject, inputsHash: d.inputsHash, analysis: d.analysis, model: d.model, createdAt: d.createdAt },
      };
    }
    case "saveRisk": {
      const r = arg as RiskRecord;
      return { type: "risk_result", agentId: null, ref: r.decisionId, payload: { decisionId: r.decisionId, phase: r.phase, pass: r.pass, checks: r.checks, createdAt: r.createdAt } };
    }
    case "saveProposal": {
      const p = arg as ProposalRecord;
      if (p.status !== "pending_approval") return null; // status changes are audited at approval/execution
      return {
        type: "proposal", agentId: p.agentId, ref: p.id, chain: p.chain,
        payload: { id: p.id, decisionId: p.decisionId, agentId: p.agentId, chain: p.chain, venue: p.venue, summary: p.summary, payloadHash: p.payloadHash, quotedAt: p.quotedAt, expiresAt: p.expiresAt, createdAt: p.createdAt },
      };
    }
    case "saveApproval": {
      const a = arg as ApprovalRecord;
      return { type: "approval", agentId: null, ref: a.proposalId, payload: { proposalId: a.proposalId, wallet: a.wallet, payloadHash: a.payloadHash, approvedAt: a.approvedAt } };
    }
    case "saveExecution": {
      const e = arg as ExecutionRecord;
      const type = e.status === "confirmed" ? "confirmation" : e.status === "failed" ? "failure" : "submission";
      return { type, agentId: null, ref: e.proposalId, tx: e.txId, payload: e };
    }
    default:
      return null;
  }
}

const AUDITED = new Set(["saveDecision", "saveRisk", "saveProposal", "saveApproval", "saveExecution"]);

export function withAudit<T extends Store>(store: T, publisher: AuditPublisher | null, opts: { now?: () => number; onError?: (e: unknown) => void } = {}): T {
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  return new Proxy(store, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (typeof prop !== "string" || !AUDITED.has(prop) || typeof v !== "function") return typeof v === "function" ? v.bind(target) : v;
      return async (arg: unknown) => {
        await (v as (x: unknown) => Promise<void>).call(target, arg); // the record itself is saved first, always
        const entry = auditEntry(prop, arg);
        if (!entry) return;
        const rec: AuditEventRecord = {
          type: entry.type, agentId: entry.agentId, refId: entry.ref, payload: entry.payload, payloadHash: hashPayload(entry.payload),
          hcsTopic: publisher?.topicId ?? null, hcsSeq: null, hcsTxId: null, hcsError: null, createdAt: now(),
        };
        if (publisher) {
          try {
            const r = await publisher.publish({ type: entry.type, agent: ens(entry.agentId), ref: entry.ref, payload: entry.payload, chain: entry.chain, tx: entry.tx });
            rec.hcsSeq = r.sequence;
            rec.hcsTxId = r.txId;
          } catch (e) {
            rec.hcsError = e instanceof Error ? e.message : String(e);
            opts.onError?.(e);
          }
        }
        try { await target.saveAuditEvent(rec); } catch (e) { opts.onError?.(e); }
      };
    },
  });
}

/** Publisher from env, or null when the operator account / topic aren't configured. */
export async function publisherFromEnv(env: Record<string, string | undefined> = process.env): Promise<AuditPublisher | null> {
  if (!env.HEDERA_OPERATOR_ID || !env.HEDERA_OPERATOR_KEY || !env.HEDERA_AUDIT_TOPIC_ID) return null;
  const { operatorClient } = await import("@tradynt/audit");
  return hcsPublisher(operatorClient(env), env.HEDERA_AUDIT_TOPIC_ID);
}
