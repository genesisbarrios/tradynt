import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { hashPayload, verifyAuditRecord, type AuditEnvelope, type MirrorTopicMessage } from "@tradynt/audit";
import { DEFAULT_RISK_CONFIG } from "@tradynt/risk";
import { PgStore, type Db } from "./pgStore";
import { withAudit, type AuditPublisher } from "./audited";
import { MemoryStore } from "./store";

const MIGRATION = readFileSync(new URL("../../../supabase/migrations/0001_init.sql", import.meta.url), "utf8");
const NOW = 1_796_400_000;

/** In-memory stand-in for an HCS topic: publishes the same envelope publishAudit would. */
function fakeTopic(topicId = "0.0.777") {
  const messages: AuditEnvelope[] = [];
  const publisher: AuditPublisher = {
    topicId,
    publish: async (e) => {
      const { payload, ...rest } = e;
      messages.push({ v: 1, app: "tradynt", ...rest, hash: hashPayload(payload), ts: NOW });
      return { sequence: messages.length, txId: `0.0.1@${NOW}.${messages.length}` };
    },
  };
  const read = async (_t: string, seq: number): Promise<MirrorTopicMessage | null> =>
    messages[seq - 1] ? { sequence: seq, consensusTimestamp: `${NOW}.0`, envelope: messages[seq - 1]!, raw: "" } : null;
  return { publisher, read, messages };
}

async function pgStore() {
  const pg = new PGlite();
  await pg.exec(MIGRATION);
  const db: Db = { query: async (text, params) => (await pg.query(text, params as unknown[])).rows as never };
  return { pg, store: new PgStore(db, () => NOW) };
}

describe("withAudit", () => {
  it("records every lifecycle write, publishes its hash, and Replay can verify it from Postgres", async () => {
    const { pg, store: base } = await pgStore();
    const topic = fakeTopic();
    const store = withAudit(base, topic.publisher, { now: () => NOW });

    const decisionId = randomUUID();
    await store.saveDecision({ id: decisionId, agentId: "momentum", action: "BUY", confidence: 80, subject: "SAUCE/HBAR", inputs: { b: 2, a: 1 }, inputsHash: hashPayload({ a: 1, b: 2 }), analysis: { z: 1, y: [1, 2] }, model: "m", createdAt: NOW });
    await store.saveRisk({ decisionId, phase: "propose", pass: true, checks: [{ name: "x", pass: true, detail: "ok" }], config: DEFAULT_RISK_CONFIG, createdAt: NOW });
    const pid = randomUUID();
    const proposal = { id: pid, decisionId, agentId: "momentum", chain: "hedera-testnet" as const, venue: "v", summary: { side: "BUY" }, txPayload: "[]", payloadHash: "h", quote: {}, quotedAt: NOW, status: "pending_approval" as const, expiresAt: NOW + 120, createdAt: NOW };
    await store.saveProposal(proposal);
    await store.saveProposal({ ...proposal, status: "confirmed" }); // status-only update is not re-audited
    await store.saveApproval({ proposalId: pid, wallet: "0.0.5", payloadHash: "h", approvedAt: NOW });
    await store.saveExecution({ proposalId: pid, txId: "0.0.5@1.1", status: "confirmed", receipt: [{ ok: true }], explorerUrl: null, submittedAt: NOW, confirmedAt: NOW });

    // Proxy passes non-audited methods through with the right `this`.
    expect((await store.listDecisions()).length).toBe(1);

    const r = (await base.replay(decisionId))!;
    expect(r.audit.map((e) => [e.type, e.hcsSeq])).toEqual([
      ["decision", 1], ["risk_result", 2], ["proposal", 3], ["approval", 4], ["confirmation", 5],
    ]);
    expect(topic.messages[0]!.agent).toBe("momentum.tradynt.eth");

    // Every stored record verifies against "Hedera" after the jsonb round trip.
    for (const e of r.audit) {
      const v = await verifyAuditRecord({ topicId: e.hcsTopic!, sequence: e.hcsSeq!, payload: e.payload, ref: e.refId, type: e.type }, topic.read);
      expect(v.ok, `${e.type}: ${v.detail}`).toBe(true);
      expect(hashPayload(e.payload)).toBe(e.payloadHash);
    }

    // Tampering with stored data after the fact is detected.
    await pg.query(`update audit_events set payload = jsonb_set(payload, '{confidence}', '99') where type = 'decision'`);
    const d = (await base.replay(decisionId))!.audit[0]!;
    const v = await verifyAuditRecord({ topicId: d.hcsTopic!, sequence: d.hcsSeq!, payload: d.payload, ref: d.refId, type: d.type }, topic.read);
    expect(v.ok).toBe(false);
    expect(v.detail).toMatch(/differs/);
  });

  it("without a publisher, still records hashes locally; publish errors never fail the write", async () => {
    const mem = new MemoryStore();
    const local = withAudit(mem, null);
    await local.saveRisk({ decisionId: "d", phase: "propose", pass: false, checks: [], config: DEFAULT_RISK_CONFIG, createdAt: NOW });
    expect(mem.audit[0]).toMatchObject({ type: "risk_result", hcsTopic: null, hcsSeq: null });

    const errors: unknown[] = [];
    const broken = withAudit(new MemoryStore(), { topicId: "0.0.1", publish: async () => { throw new Error("network down"); } }, { onError: (e) => errors.push(e) });
    await broken.saveRisk({ decisionId: "d", phase: "propose", pass: true, checks: [], config: DEFAULT_RISK_CONFIG, createdAt: NOW });
    expect(errors.length).toBe(1);
  });

  it("verification rejects a message for a different record", async () => {
    const topic = fakeTopic();
    await topic.publisher.publish({ type: "approval", agent: "x", ref: "p1", payload: { a: 1 } });
    const v = await verifyAuditRecord({ topicId: "0.0.777", sequence: 1, payload: { a: 1 }, ref: "p2", type: "approval" }, topic.read);
    expect(v.ok).toBe(false);
  });
});
