import { connection } from "next/server";
import { decodeProposalPayload } from "@tradynt/execution";
import { getStore } from "@/lib/db";

// Proposals for the approval queue, each with its payload decoded from the stored bytes
// and the payload hash re-checked. Read-only.
export async function GET() {
  await connection();
  const store = getStore();
  if (!store) return Response.json({ connected: false, proposals: [] });

  const now = Math.floor(Date.now() / 1000);
  const all = await store.listProposals();
  const proposals = await Promise.all(all.slice(0, 50).map(async (p) => {
    const expired = p.status === "pending_approval" && p.expiresAt <= now;
    const risk = await store.riskChecks(p.decisionId);
    return {
      id: p.id, agentId: p.agentId, chain: p.chain, venue: p.venue, summary: p.summary,
      status: expired ? "expired" : p.status, expiresAt: p.expiresAt, createdAt: p.createdAt, quotedAt: p.quotedAt,
      payloadHash: p.payloadHash, txPayload: p.txPayload,
      decoded: decodeProposalPayload(p),
      risk: risk.at(-1) ?? null,
    };
  }));
  return Response.json({ connected: true, now, proposals });
}
