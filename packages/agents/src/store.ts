import type { Check, PortfolioState, RiskConfig } from "@tradynt/risk";

// Persistence boundary. MemoryStore runs today; a Supabase implementation plugs in later
// with the same interface (tables in supabase/migrations/0001_init.sql).

export type DecisionRecord = {
  id: string;
  agentId: string;
  action: string;
  confidence: number | null;
  subject: string;
  inputs: unknown;
  inputsHash: string;
  analysis: unknown;
  model: string | null;
  createdAt: number;
};

export type RiskRecord = { decisionId: string; phase: "propose" | "approve" | "submit"; pass: boolean; checks: Check[]; config: RiskConfig; createdAt: number };

export type ProposalRecord = {
  id: string;
  decisionId: string;
  agentId: string;
  chain: "hedera-testnet" | "sepolia";
  venue: string;
  summary: Record<string, string>;
  txPayload: string; // base64 unsigned bytes (Hedera) or 0x calldata (EVM)
  payloadHash: string;
  quote: unknown;
  quotedAt: number;
  status: "pending_approval" | "approved" | "submitted" | "confirmed" | "failed" | "invalidated" | "expired";
  expiresAt: number;
  createdAt: number;
};

export type ApprovalRecord = { proposalId: string; wallet: string; payloadHash: string; approvedAt: number };
export type ExecutionRecord = {
  proposalId: string; txId: string; status: "submitted" | "confirmed" | "failed"; receipt: unknown;
  explorerUrl: string | null; submittedAt: number; confirmedAt: number | null;
};

export type AuditEventRecord = {
  type: "decision" | "risk_result" | "proposal" | "approval" | "submission" | "confirmation" | "failure";
  agentId: string | null;
  refId: string;
  payload: unknown;
  payloadHash: string;
  hcsTopic: string | null;
  hcsSeq: number | null;
  hcsTxId: string | null;
  hcsError: string | null;
  createdAt: number;
};

/** Everything recorded for one decision, in order, for Decision Replay. */
export type ReplayBundle = {
  decision: DecisionRecord;
  risks: RiskRecord[];
  proposals: ProposalRecord[];
  approvals: ApprovalRecord[];
  executions: ExecutionRecord[];
  audit: AuditEventRecord[];
};

export interface Store {
  saveDecision(d: DecisionRecord): Promise<void>;
  saveRisk(r: RiskRecord): Promise<void>;
  saveProposal(p: ProposalRecord): Promise<void>;
  getProposal(id: string): Promise<ProposalRecord | null>;
  setProposalStatus(id: string, status: ProposalRecord["status"]): Promise<void>;
  saveApproval(a: ApprovalRecord): Promise<void>;
  saveExecution(e: ExecutionRecord): Promise<void>;
  listProposals(filter?: { status?: ProposalRecord["status"]; agentId?: string }): Promise<ProposalRecord[]>;
  listDecisions(agentId?: string, limit?: number): Promise<DecisionRecord[]>;
  portfolioState(agentId: string, live: { valueUsd: number; exposureUsd: number }): Promise<PortfolioState>;
  killSwitchActive(): Promise<boolean>;
  /** Dedup for inputs that cost an LLM call (e.g. headlines). */
  saveAuditEvent(e: AuditEventRecord): Promise<void>;
  hasSeen(key: string): Promise<boolean>;
  markSeen(key: string): Promise<void>;
}

const dayStart = (now: number) => now - (now % 86400);

export class MemoryStore implements Store {
  decisions: DecisionRecord[] = [];
  risks: RiskRecord[] = [];
  proposals: ProposalRecord[] = [];
  killSwitch = false;
  dayStartValue = new Map<string, number>();

  async saveDecision(d: DecisionRecord) { this.decisions.push(d); }
  async saveRisk(r: RiskRecord) { this.risks.push(r); }
  async saveProposal(p: ProposalRecord) {
    const i = this.proposals.findIndex((x) => x.id === p.id);
    if (i >= 0) this.proposals[i] = p; else this.proposals.push(p);
  }
  approvals: ApprovalRecord[] = [];
  executions: ExecutionRecord[] = [];
  async getProposal(id: string) { return this.proposals.find((p) => p.id === id) ?? null; }
  async setProposalStatus(id: string, status: ProposalRecord["status"]) {
    const p = this.proposals.find((x) => x.id === id);
    if (p) p.status = status;
  }
  async saveApproval(a: ApprovalRecord) { this.approvals = [...this.approvals.filter((x) => x.proposalId !== a.proposalId), a]; }
  async saveExecution(e: ExecutionRecord) { this.executions = [...this.executions.filter((x) => x.proposalId !== e.proposalId), e]; }
  async listProposals(f: { status?: ProposalRecord["status"]; agentId?: string } = {}) {
    return this.proposals.filter((p) => (!f.status || p.status === f.status) && (!f.agentId || p.agentId === f.agentId)).sort((a, b) => b.createdAt - a.createdAt);
  }
  async listDecisions(agentId?: string, limit = 50) {
    return this.decisions.filter((d) => !agentId || d.agentId === agentId).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }
  async portfolioState(agentId: string, live: { valueUsd: number; exposureUsd: number }): Promise<PortfolioState> {
    const now = Math.floor(Date.now() / 1000);
    const key = `${agentId}:${dayStart(now)}`;
    if (!this.dayStartValue.has(key)) this.dayStartValue.set(key, live.valueUsd);
    const today = this.proposals.filter((p) => p.agentId === agentId && p.createdAt >= dayStart(now) && p.status === "confirmed");
    return {
      valueUsd: live.valueUsd,
      exposureUsd: live.exposureUsd,
      dayStartValueUsd: this.dayStartValue.get(key)!,
      tradesToday: today.length,
      consecutiveLosses: 0, // filled from positions once P&L tracking is in the database
      lastLossAt: null,
      recentProposals: this.proposals.filter((p) => p.agentId === agentId).map((p) => ({
        agentId: p.agentId, asset: p.summary.asset ?? p.summary.receiveToken ?? p.summary.market ?? "", side: p.summary.side ?? "", createdAt: p.createdAt,
      })),
    };
  }
  async killSwitchActive() { return this.killSwitch; }
  audit: AuditEventRecord[] = [];
  async saveAuditEvent(e: AuditEventRecord) { this.audit.push(e); }
  seen = new Set<string>();
  async hasSeen(key: string) { return this.seen.has(key); }
  async markSeen(key: string) { this.seen.add(key); }
}
