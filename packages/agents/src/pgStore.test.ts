import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_RISK_CONFIG } from "@tradynt/risk";
import { hashPayload } from "@tradynt/audit";
import { PgStore, type Db } from "./pgStore";
import type { ProposalRecord } from "./store";

// Runs the real migration in an in-process Postgres (PGlite) and exercises PgStore against it.
const MIGRATION = readFileSync(new URL("../../../supabase/migrations/0001_init.sql", import.meta.url), "utf8");
const NOW = 1_796_400_000; // fixed clock

let pg: PGlite;
let store: PgStore;

beforeEach(async () => {
  pg = new PGlite();
  await pg.exec(MIGRATION);
  const db: Db = { query: async (text, params) => (await pg.query(text, params as unknown[])).rows as never };
  store = new PgStore(db, () => NOW);
});

const decision = (id = randomUUID()) => ({
  id, agentId: "momentum", action: "BUY", confidence: 80, subject: "SAUCE/HBAR",
  inputs: { a: 1 }, inputsHash: "h", analysis: { x: "y" }, model: "stub", createdAt: NOW - 10,
});
const proposal = (decisionId: string, over: Partial<ProposalRecord> = {}): ProposalRecord => ({
  id: randomUUID(), decisionId, agentId: "momentum", chain: "hedera-testnet", venue: "saucerswap-v2",
  summary: { side: "BUY", asset: "0.0.1183558" }, txPayload: "[]", payloadHash: "abc", quote: { q: 1 },
  quotedAt: NOW - 5, status: "pending_approval", expiresAt: NOW + 120, createdAt: NOW - 5, ...over,
});

describe("PgStore against the real migration", () => {
  it("round-trips decisions, risk checks and proposals", async () => {
    const d = decision();
    await store.saveDecision(d);
    await store.saveRisk({ decisionId: d.id, phase: "propose", pass: true, checks: [{ name: "x", pass: true, detail: "ok" }], config: DEFAULT_RISK_CONFIG, createdAt: NOW });
    const p = proposal(d.id);
    await store.saveProposal(p);

    expect(await store.listDecisions("momentum")).toEqual([d]);
    expect((await store.riskChecks(d.id)).map((r) => [r.phase, r.pass, r.checks[0]!.name])).toEqual([["propose", true, "x"]]);
    expect(await store.listProposals({ status: "pending_approval" })).toEqual([p]);
    // jsonb columns hold objects, not double-encoded strings
    const types = await pg.query<{ s: string; i: string; c: string }>(
      `select jsonb_typeof(p.summary) s, jsonb_typeof(d.inputs) i, jsonb_typeof(r.checks) c
       from proposals p join decisions d on d.id = p.decision_id join risk_checks r on r.decision_id = d.id`);
    expect(types.rows[0]).toEqual({ s: "object", i: "object", c: "array" });
    expect(await store.getProposal(p.id)).toEqual(p);

    await store.setProposalStatus(p.id, "approved");
    expect((await store.getProposal(p.id))?.status).toBe("approved");
    await store.saveApproval({ proposalId: p.id, wallet: "0.0.5005", payloadHash: p.payloadHash, approvedAt: NOW });
    await store.saveExecution({ proposalId: p.id, txId: "0.0.5005@1.2", status: "submitted", receipt: null, explorerUrl: null, submittedAt: NOW, confirmedAt: null });
    await store.saveExecution({ proposalId: p.id, txId: "0.0.5005@1.2", status: "confirmed", receipt: { ok: true }, explorerUrl: "https://x", submittedAt: NOW, confirmedAt: NOW + 3 });
    const ex = await pg.query<{ status: string; t: string; c: number }>(`select status, jsonb_typeof(receipt) t, extract(epoch from confirmed_at)::int c from executions`);
    expect(ex.rows).toEqual([{ status: "confirmed", t: "object", c: NOW + 3 }]);
    await store.saveProposal({ ...p, status: "confirmed" }); // status update only
    expect((await store.getProposal(p.id))?.status).toBe("confirmed");
    expect(await store.listProposals({ status: "pending_approval" })).toEqual([]);
  });

  it("portfolio state: day-start baseline, trades today, duplicates, loss streak", async () => {
    const d = decision();
    await store.saveDecision(d);
    await store.saveProposal(proposal(d.id, { status: "confirmed" }));

    const s1 = await store.portfolioState("momentum", { valueUsd: 100, exposureUsd: 10 });
    expect(s1.dayStartValueUsd).toBe(100);
    expect(s1.tradesToday).toBe(1);
    expect(s1.recentProposals).toEqual([{ agentId: "momentum", asset: "0.0.1183558", side: "BUY", createdAt: NOW - 5 }]);
    // Baseline stays at the first snapshot of the day.
    expect((await store.portfolioState("momentum", { valueUsd: 90, exposureUsd: 10 })).dayStartValueUsd).toBe(100);

    for (const [pnl, ago] of [[5, 300], [-1, 200], [-2, 100]] as const) {
      await pg.query(
        `insert into positions (agent_id, chain, asset, side, size, entry_price, cost_usd, status, realized_pnl_usd, closed_at)
         values ('momentum', 'hedera-testnet', 'x', 'LONG', 1, 1, 1, 'closed', $1, to_timestamp($2))`, [pnl, NOW - ago]);
    }
    const s2 = await store.portfolioState("momentum", { valueUsd: 90, exposureUsd: 10 });
    expect(s2.consecutiveLosses).toBe(2);
    expect(s2.lastLossAt).toBe(NOW - 100);
  });

  it("kill switch reads the seeded row and fails closed without it", async () => {
    expect(await store.killSwitchActive()).toBe(false);
    await store.setKillSwitch(true, "test");
    expect(await store.killSwitchActive()).toBe(true);
    expect(await store.killSwitchStatus()).toMatchObject({ active: true, reason: "test" });
    await pg.query("delete from kill_switch");
    expect(await store.killSwitchActive()).toBe(true);
    expect((await store.killSwitchStatus()).active).toBe(true);
  });

  it("recent risk checks come newest first with their decision", async () => {
    const d = decision();
    await store.saveDecision(d);
    await store.saveRisk({ decisionId: d.id, phase: "propose", pass: true, checks: [], config: DEFAULT_RISK_CONFIG, createdAt: NOW - 5 });
    await store.saveRisk({ decisionId: d.id, phase: "approve", pass: false, checks: [{ name: "slippage", pass: false, detail: "too high" }], config: DEFAULT_RISK_CONFIG, createdAt: NOW });
    const rows = await store.recentRiskChecks(10);
    expect(rows.map((r) => [r.phase, r.pass, r.agentId, r.action, r.subject])).toEqual([
      ["approve", false, "momentum", "BUY", "SAUCE/HBAR"], ["propose", true, "momentum", "BUY", "SAUCE/HBAR"],
    ]);
  });

  it("seen keys", async () => {
    expect(await store.hasSeen("news:a")).toBe(false);
    await store.markSeen("news:a");
    await store.markSeen("news:a");
    expect(await store.hasSeen("news:a")).toBe(true);
  });

  it("replay bundle: full chain for a decision, and the inputs hash survives the jsonb round trip", async () => {
    const inputs = { z: 1, a: { y: [3, 2, { k: "v", b: null }], x: 0.30000000000000004 }, pair: "SAUCE/HBAR" };
    const d = { ...decision(), inputs, inputsHash: hashPayload(inputs) };
    await store.saveDecision(d);
    await store.saveRisk({ decisionId: d.id, phase: "propose", pass: true, checks: [], config: DEFAULT_RISK_CONFIG, createdAt: NOW - 9 });
    const p = proposal(d.id);
    await store.saveProposal(p);
    await store.saveRisk({ decisionId: d.id, phase: "approve", pass: true, checks: [], config: DEFAULT_RISK_CONFIG, createdAt: NOW - 3 });
    await store.saveApproval({ proposalId: p.id, wallet: "0.0.5005", payloadHash: p.payloadHash, approvedAt: NOW - 3 });
    await store.saveExecution({ proposalId: p.id, txId: "0.0.5005@1.2", status: "confirmed", receipt: { ok: true }, explorerUrl: "https://x", submittedAt: NOW - 2, confirmedAt: NOW });

    const r = (await store.replay(d.id))!;
    expect(hashPayload(r.decision.inputs)).toBe(d.inputsHash); // jsonb reorders keys; canonical hashing doesn't care
    expect(r.risks.map((x) => x.phase)).toEqual(["propose", "approve"]);
    expect(r.proposals).toEqual([p]);
    expect(r.approvals).toEqual([{ proposalId: p.id, wallet: "0.0.5005", payloadHash: p.payloadHash, approvedAt: NOW - 3 }]);
    expect(r.executions[0]).toMatchObject({ status: "confirmed", confirmedAt: NOW, receipt: { ok: true } });
    expect(await store.replay(randomUUID())).toBeNull();
  });
});
