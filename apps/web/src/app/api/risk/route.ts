import { connection } from "next/server";
import { isAddress } from "viem";
import { getStore } from "@/lib/db";

// Risk Center read model: emergency stop state and the latest risk evaluations. Read-only.
export async function GET() {
  await connection();
  const owner = process.env.SEPOLIA_USER_ADDRESS;
  const ownerAddress = owner && isAddress(owner) ? owner : null;
  const store = getStore();
  if (!store) return Response.json({ connected: false, ownerAddress, killSwitch: null, checks: [] });
  const [killSwitch, checks] = await Promise.all([store.killSwitchStatus(), store.recentRiskChecks(40)]);
  return Response.json({
    connected: true, ownerAddress, killSwitch,
    checks: checks.map((c) => ({ decisionId: c.decisionId, agentId: c.agentId, action: c.action, subject: c.subject, phase: c.phase, pass: c.pass, checks: c.checks, createdAt: c.createdAt })),
  });
}
