import { parseKillSwitchRequest, verifyKillSwitchRequest } from "@tradynt/agents";
import { getStore } from "@/lib/db";

// Turns the emergency stop on or off. Only a fresh message signed by the owner wallet
// (SEPOLIA_USER_ADDRESS) is accepted. Agents and the approval gate read the stop on every trade.
export async function POST(req: Request) {
  const store = getStore();
  if (!store) return Response.json({ ok: false, error: "Database not connected" }, { status: 503 });
  const parsed = parseKillSwitchRequest(await req.json().catch(() => null));
  if (typeof parsed === "string") return Response.json({ ok: false, error: parsed }, { status: 400 });
  const denied = await verifyKillSwitchRequest(parsed, process.env.SEPOLIA_USER_ADDRESS, Math.floor(Date.now() / 1000));
  if (denied) return Response.json({ ok: false, error: denied }, { status: 403 });
  await store.setKillSwitch(parsed.active, parsed.reason.trim() || null);
  return Response.json({ ok: true, killSwitch: await store.killSwitchStatus() });
}
