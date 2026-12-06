import postgres from "postgres";
import type { PortfolioState } from "@tradynt/risk";
import type { AuditEventRecord, ApprovalRecord, DecisionRecord, ExecutionRecord, ProposalRecord, ReplayBundle, RiskRecord, Store } from "./store";

// Postgres-backed Store (Supabase in production). Talks plain SQL through a minimal `Db`,
// so the same code runs against Supabase (postgres driver) and PGlite in tests.
// Tables: supabase/migrations/0001_init.sql. Times in the API are unix seconds.

export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  close?(): Promise<void>;
}

/**
 * Supabase connection string (Project Settings -> Database). With the transaction pooler (port 6543)
 * prepared statements must be off, which is the default here.
 */
export function postgresDb(url = process.env.DATABASE_URL): Db {
  if (!url) throw new Error("DATABASE_URL missing");
  const sql = postgres(url, { prepare: false, max: 5, idle_timeout: 20 });
  return {
    query: async <T,>(text: string, params: unknown[] = []) => (await sql.unsafe(text, params as never[])) as unknown as T[],
    close: () => sql.end(),
  };
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const json = (v: unknown) => JSON.stringify(v ?? null);
const dayStart = (now: number) => now - (now % 86400);

type ProposalRow = {
  id: string; decision_id: string; agent_id: string; chain: ProposalRecord["chain"]; venue: string; summary: Record<string, string>;
  tx_payload: string; payload_hash: string; quote: unknown; quoted_at: string | number; status: ProposalRecord["status"];
  expires_at: string | number; created_at: string | number;
};
const toProposal = (r: ProposalRow): ProposalRecord => ({
  id: r.id, decisionId: r.decision_id, agentId: r.agent_id, chain: r.chain, venue: r.venue, summary: r.summary,
  txPayload: r.tx_payload, payloadHash: r.payload_hash, quote: r.quote, quotedAt: Number(r.quoted_at), status: r.status,
  expiresAt: Number(r.expires_at), createdAt: Number(r.created_at),
});
const PROPOSAL_COLS = `id, decision_id, agent_id, chain, venue, summary, tx_payload, payload_hash, quote,
  extract(epoch from quoted_at)::bigint as quoted_at, status,
  extract(epoch from expires_at)::bigint as expires_at, extract(epoch from created_at)::bigint as created_at`;

export class PgStore implements Store {
  constructor(private db: Db, private clock: () => number = () => Math.floor(Date.now() / 1000)) {}

  async saveDecision(d: DecisionRecord) {
    await this.db.query(
      `insert into decisions (id, agent_id, action, confidence, subject, inputs, inputs_hash, analysis, model, created_at)
       values ($1, $2, $3, $4, $5, $6::text::jsonb, $7, $8::text::jsonb, $9, to_timestamp($10))`,
      [d.id, d.agentId, d.action, d.confidence, d.subject, json(d.inputs), d.inputsHash, json(d.analysis), d.model, d.createdAt],
    );
  }

  async saveRisk(r: RiskRecord) {
    await this.db.query(
      `insert into risk_checks (decision_id, phase, pass, checks, config, created_at) values ($1, $2, $3, $4::text::jsonb, $5::text::jsonb, to_timestamp($6))`,
      [r.decisionId, r.phase, r.pass, json(r.checks), json(r.config), r.createdAt],
    );
  }

  async saveProposal(p: ProposalRecord) {
    await this.db.query(
      `insert into proposals (id, decision_id, agent_id, chain, venue, summary, tx_payload, payload_hash, quote, quoted_at, status, expires_at, created_at)
       values ($1, $2, $3, $4, $5, $6::text::jsonb, $7, $8, $9::text::jsonb, to_timestamp($10), $11, to_timestamp($12), to_timestamp($13))
       on conflict (id) do update set status = excluded.status`,
      [p.id, p.decisionId, p.agentId, p.chain, p.venue, json(p.summary), p.txPayload, p.payloadHash, json(p.quote), p.quotedAt, p.status, p.expiresAt, p.createdAt],
    );
  }

  async listProposals(f: { status?: ProposalRecord["status"]; agentId?: string } = {}) {
    const rows = await this.db.query<ProposalRow>(
      `select ${PROPOSAL_COLS} from proposals
       where ($1::text is null or status = $1) and ($2::text is null or agent_id = $2)
       order by created_at desc limit 200`,
      [f.status ?? null, f.agentId ?? null],
    );
    return rows.map(toProposal);
  }

  async getProposal(id: string): Promise<ProposalRecord | null> {
    const [r] = await this.db.query<ProposalRow>(`select ${PROPOSAL_COLS} from proposals where id = $1`, [id]);
    return r ? toProposal(r) : null;
  }

  async riskChecks(decisionId: string): Promise<RiskRecord[]> {
    const rows = await this.db.query<{ phase: RiskRecord["phase"]; pass: boolean; checks: RiskRecord["checks"]; config: RiskRecord["config"]; created_at: string | number }>(
      `select phase, pass, checks, config, extract(epoch from created_at)::bigint as created_at from risk_checks where decision_id = $1 order by created_at asc, id asc`,
      [decisionId]);
    return rows.map((r) => ({ decisionId, phase: r.phase, pass: r.pass, checks: r.checks, config: r.config, createdAt: Number(r.created_at) }));
  }

  async setProposalStatus(id: string, status: ProposalRecord["status"]) {
    await this.db.query(`update proposals set status = $2 where id = $1`, [id, status]);
  }

  async saveApproval(a: ApprovalRecord) {
    await this.db.query(
      `insert into approvals (proposal_id, wallet, payload_hash, approved_at) values ($1, $2, $3, to_timestamp($4))
       on conflict (proposal_id) do update set wallet = excluded.wallet, payload_hash = excluded.payload_hash, approved_at = excluded.approved_at`,
      [a.proposalId, a.wallet, a.payloadHash, a.approvedAt]);
  }

  async saveExecution(e: ExecutionRecord) {
    await this.db.query(
      `insert into executions (proposal_id, tx_id, status, receipt, explorer_url, submitted_at, confirmed_at)
       values ($1, $2, $3, $4::text::jsonb, $5, to_timestamp($6), case when $7::bigint is null then null else to_timestamp($7::bigint) end)
       on conflict (proposal_id) do update set tx_id = excluded.tx_id, status = excluded.status, receipt = excluded.receipt,
         explorer_url = excluded.explorer_url, confirmed_at = excluded.confirmed_at`,
      [e.proposalId, e.txId, e.status, JSON.stringify(e.receipt ?? null), e.explorerUrl, e.submittedAt, e.confirmedAt]);
  }

  async replay(decisionId: string): Promise<ReplayBundle | null> {
    const [decision] = await this.decisionsWhere(`id = $1`, [decisionId], 1);
    if (!decision) return null;
    const proposals = (await this.db.query<ProposalRow>(`select ${PROPOSAL_COLS} from proposals where decision_id = $1 order by created_at`, [decisionId])).map(toProposal);
    const ids = proposals.map((p) => p.id);
    const approvals = ids.length === 0 ? [] : (await this.db.query<{ proposal_id: string; wallet: string; payload_hash: string; approved_at: string | number }>(
      `select proposal_id, wallet, payload_hash, extract(epoch from approved_at)::bigint as approved_at from approvals where proposal_id = any($1::uuid[])`, [ids]))
      .map((r) => ({ proposalId: r.proposal_id, wallet: r.wallet, payloadHash: r.payload_hash, approvedAt: Number(r.approved_at) }));
    const executions = ids.length === 0 ? [] : (await this.db.query<{
      proposal_id: string; tx_id: string; status: ExecutionRecord["status"]; receipt: unknown; explorer_url: string | null;
      submitted_at: string | number; confirmed_at: string | number | null;
    }>(
      `select proposal_id, tx_id, status, receipt, explorer_url, extract(epoch from submitted_at)::bigint as submitted_at,
              extract(epoch from confirmed_at)::bigint as confirmed_at from executions where proposal_id = any($1::uuid[])`, [ids]))
      .map((r) => ({ proposalId: r.proposal_id, txId: r.tx_id, status: r.status, receipt: r.receipt, explorerUrl: r.explorer_url,
        submittedAt: Number(r.submitted_at), confirmedAt: r.confirmed_at === null ? null : Number(r.confirmed_at) }));
    const audit = await this.auditEvents([decisionId, ...ids]);
    return { decision, risks: await this.riskChecks(decisionId), proposals, approvals, executions, audit };
  }

  private async decisionsWhere(where: string, params: unknown[], limit: number): Promise<DecisionRecord[]> {
    const rows = await this.db.query<{
      id: string; agent_id: string; action: string; confidence: number | null; subject: string; inputs: unknown;
      inputs_hash: string; analysis: unknown; model: string | null; created_at: string | number;
    }>(
      `select id, agent_id, action, confidence, subject, inputs, inputs_hash, analysis, model, extract(epoch from created_at)::bigint as created_at
       from decisions where ${where} order by created_at desc limit ${Math.floor(limit)}`, params);
    return rows.map((r) => ({
      id: r.id, agentId: r.agent_id, action: r.action, confidence: num(r.confidence), subject: r.subject, inputs: r.inputs,
      inputsHash: r.inputs_hash, analysis: r.analysis, model: r.model, createdAt: Number(r.created_at),
    }));
  }

  async listDecisions(agentId?: string, limit = 50) {
    return this.decisionsWhere(`($1::text is null or agent_id = $1)`, [agentId ?? null], limit);
  }

  async portfolioState(agentId: string, live: { valueUsd: number; exposureUsd: number }): Promise<PortfolioState> {
    const now = this.clock();
    const start = dayStart(now);
    const wallet = `agent:${agentId}`;

    // First snapshot of the UTC day is the drawdown baseline; record one if there is none yet.
    let [snap] = await this.db.query<{ value_usd: string }>(
      `select value_usd from portfolio_snapshots where wallet = $1 and ts >= to_timestamp($2) order by ts asc limit 1`, [wallet, start]);
    if (!snap) {
      await this.db.query(`insert into portfolio_snapshots (wallet, chain, value_usd, exposure_usd, ts) values ($1, 'all', $2, $3, to_timestamp($4))`,
        [wallet, live.valueUsd, live.exposureUsd, now]);
      snap = { value_usd: String(live.valueUsd) };
    }

    const [trades] = await this.db.query<{ n: string }>(
      `select count(*) as n from proposals where agent_id = $1 and status = 'confirmed' and created_at >= to_timestamp($2)`, [agentId, start]);

    // Consecutive losses = closed positions with negative P&L, newest first, until the first non-loss.
    const closed = await this.db.query<{ pnl: string; closed_at: string | number }>(
      `select realized_pnl_usd as pnl, extract(epoch from closed_at)::bigint as closed_at from positions
       where agent_id = $1 and status in ('closed', 'resolved') and realized_pnl_usd is not null and closed_at is not null
       order by closed_at desc limit 20`, [agentId]);
    let consecutiveLosses = 0;
    for (const c of closed) { if (Number(c.pnl) < 0) consecutiveLosses++; else break; }
    const lastLossAt = consecutiveLosses > 0 ? Number(closed[0]!.closed_at) : null;

    const recent = await this.db.query<{ agent_id: string; asset: string | null; side: string | null; created_at: string | number }>(
      `select agent_id, coalesce(summary->>'asset', summary->>'receiveToken', summary->>'market') as asset, summary->>'side' as side,
              extract(epoch from created_at)::bigint as created_at
       from proposals where agent_id = $1 and created_at >= to_timestamp($2) order by created_at desc`, [agentId, now - 86400]);

    return {
      valueUsd: live.valueUsd,
      exposureUsd: live.exposureUsd,
      dayStartValueUsd: Number(snap.value_usd),
      tradesToday: Number(trades?.n ?? 0),
      consecutiveLosses,
      lastLossAt,
      recentProposals: recent.map((r) => ({ agentId: r.agent_id, asset: r.asset ?? "", side: r.side ?? "", createdAt: Number(r.created_at) })),
    };
  }

  /** Fails closed: a missing row or a read error counts as stopped. */
  async killSwitchActive() {
    try {
      const [r] = await this.db.query<{ active: boolean }>(`select active from kill_switch where id = 1`);
      return r ? r.active : true;
    } catch {
      return true;
    }
  }

  /** Current stop state for the Risk Center. A missing row reads as stopped (fail closed). */
  async killSwitchStatus(): Promise<{ active: boolean; reason: string | null; updatedAt: number | null }> {
    const [r] = await this.db.query<{ active: boolean; reason: string | null; updated_at: string | number }>(
      `select active, reason, extract(epoch from updated_at)::bigint as updated_at from kill_switch where id = 1`);
    return r ? { active: r.active, reason: r.reason, updatedAt: Number(r.updated_at) } : { active: true, reason: "kill_switch row missing", updatedAt: null };
  }

  /** Latest risk evaluations across all agents, with the decision they belong to. */
  async recentRiskChecks(limit = 50): Promise<(RiskRecord & { agentId: string; action: string; subject: string })[]> {
    const rows = await this.db.query<{
      decision_id: string; phase: RiskRecord["phase"]; pass: boolean; checks: RiskRecord["checks"]; config: RiskRecord["config"];
      created_at: string | number; agent_id: string; action: string; subject: string;
    }>(
      `select r.decision_id, r.phase, r.pass, r.checks, r.config, extract(epoch from r.created_at)::bigint as created_at,
              d.agent_id, d.action, d.subject
       from risk_checks r join decisions d on d.id = r.decision_id
       order by r.created_at desc, r.id desc limit ${Math.floor(limit)}`);
    return rows.map((r) => ({
      decisionId: r.decision_id, phase: r.phase, pass: r.pass, checks: r.checks, config: r.config, createdAt: Number(r.created_at),
      agentId: r.agent_id, action: r.action, subject: r.subject,
    }));
  }

  async setKillSwitch(active: boolean, reason: string | null) {
    await this.db.query(`update kill_switch set active = $1, reason = $2, updated_at = now() where id = 1`, [active, reason]);
  }

  async saveAuditEvent(e: AuditEventRecord) {
    await this.db.query(
      `insert into audit_events (type, agent_id, ref_id, payload, payload_hash, hcs_topic, hcs_seq, hcs_tx_id, hcs_error, created_at)
       values ($1, $2, $3, $4::text::jsonb, $5, $6, $7, $8, $9, to_timestamp($10))`,
      [e.type, e.agentId, e.refId, JSON.stringify(e.payload ?? null), e.payloadHash, e.hcsTopic, e.hcsSeq, e.hcsTxId, e.hcsError, e.createdAt]);
  }

  async auditEvents(refIds: string[]): Promise<AuditEventRecord[]> {
    if (refIds.length === 0) return [];
    const rows = await this.db.query<{
      type: AuditEventRecord["type"]; agent_id: string | null; ref_id: string; payload: unknown; payload_hash: string;
      hcs_topic: string | null; hcs_seq: string | number | null; hcs_tx_id: string | null; hcs_error: string | null; created_at: string | number;
    }>(
      `select type, agent_id, ref_id, payload, payload_hash, hcs_topic, hcs_seq, hcs_tx_id, hcs_error, extract(epoch from created_at)::bigint as created_at
       from audit_events where ref_id = any($1::text[]) order by local_seq asc`, [refIds]);
    return rows.map((r) => ({
      type: r.type, agentId: r.agent_id, refId: r.ref_id, payload: r.payload, payloadHash: r.payload_hash, hcsTopic: r.hcs_topic,
      hcsSeq: r.hcs_seq === null ? null : Number(r.hcs_seq), hcsTxId: r.hcs_tx_id, hcsError: r.hcs_error, createdAt: Number(r.created_at),
    }));
  }

  async hasSeen(key: string) {
    return (await this.db.query(`select 1 from seen_keys where key = $1`, [key])).length > 0;
  }

  async markSeen(key: string) {
    await this.db.query(`insert into seen_keys (key) values ($1) on conflict do nothing`, [key]);
  }
}
