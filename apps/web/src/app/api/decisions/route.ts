import { connection } from "next/server";
import { getStore } from "@/lib/db";

// Recent agent decisions (including HOLDs) for Activity and Decision Replay. Read-only.
export async function GET(req: Request) {
  await connection();
  const store = getStore();
  if (!store) return Response.json({ connected: false, decisions: [] });
  const agent = new URL(req.url).searchParams.get("agent") ?? undefined;
  const decisions = await store.listDecisions(agent, 100);
  return Response.json({
    connected: true,
    decisions: decisions.map((d) => ({ id: d.id, agentId: d.agentId, action: d.action, confidence: d.confidence, subject: d.subject, model: d.model, analysis: d.analysis ?? null, createdAt: d.createdAt })),
  });
}
