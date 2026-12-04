import { connection } from "next/server";
import { hashPayload } from "@tradynt/audit";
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
    hcs: null, // anchored once the audit topic exists (needs the new operator account)
  });
}
