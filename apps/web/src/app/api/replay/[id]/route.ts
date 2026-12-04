import { connection } from "next/server";
import { hashPayload, verifyAuditRecord } from "@tradynt/audit";
import { decodeProposalPayload } from "@tradynt/execution";
import { getStore } from "@/lib/db";

// Everything recorded for one decision, with each hash recomputed from the stored data.
export async function GET(_req: Request, ctx: RouteContext<"/api/replay/[id]">) {
  await connection();
  const store = getStore();
  if (!store) return Response.json({ connected: false }, { status: 503 });
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "bad id" }, { status: 400 });
  const r = await store.replay(id);
  if (!r) return Response.json({ error: "not found" }, { status: 404 });
  const recomputed = hashPayload(r.decision.inputs);
  return Response.json({
    connected: true,
    decision: { ...r.decision, inputsHashRecomputed: recomputed, inputsHashOk: recomputed === r.decision.inputsHash },
    risks: r.risks.map((x) => ({ phase: x.phase, pass: x.pass, checks: x.checks, createdAt: x.createdAt })),
    proposals: r.proposals.map((p) => ({ id: p.id, chain: p.chain, venue: p.venue, summary: p.summary, status: p.status, payloadHash: p.payloadHash, createdAt: p.createdAt, decoded: decodeProposalPayload(p) })),
    approvals: r.approvals,
    executions: r.executions,
    audit: await Promise.all(r.audit.map(async (e) => {
      const localOk = hashPayload(e.payload) === e.payloadHash;
      const hedera = e.hcsTopic && e.hcsSeq !== null
        ? await verifyAuditRecord({ topicId: e.hcsTopic, sequence: e.hcsSeq, payload: e.payload, ref: e.refId, type: e.type })
        : null;
      return { type: e.type, refId: e.refId, payloadHash: e.payloadHash, localOk, hcsTopic: e.hcsTopic, hcsSeq: e.hcsSeq, hcsError: e.hcsError, createdAt: e.createdAt, hedera };
    })),
  });
}
