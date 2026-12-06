import { connection } from "next/server";
import { ensSnapshot, findAgent } from "@/lib/ens";

// A2A agent card for an agent's ENS name (the agent-endpoint[a2a] record points here).
// Description and capabilities come from the live ENS records when the name resolves.
export async function GET(req: Request, ctx: { params: Promise<{ name: string }> }) {
  await connection();
  const { name } = await ctx.params;
  const agent = findAgent(decodeURIComponent(name));
  if (!agent) return Response.json({ error: `Unknown agent ${name}` }, { status: 404 });

  const snap = await ensSnapshot();
  const view = snap.agents.find((v) => v.agent.id === agent.id);
  const rec = view?.resolved ? view.records : {};
  const list = (k: string, fallback: string[]) => {
    try {
      const v = rec[k];
      return v ? (JSON.parse(v) as string[]) : fallback;
    } catch {
      return fallback;
    }
  };
  const origin = new URL(req.url).origin;
  const capabilities = list("agent.capabilities", agent.capabilities);

  return Response.json({
    protocolVersion: "0.3.0",
    name: agent.name,
    description: rec.description ?? agent.description,
    url: `${origin}/agents`,
    version: rec["agent.version"] ?? "1",
    provider: { organization: "Tradynt", url: origin },
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    skills: capabilities.map((c) => ({ id: c, name: c, description: `${agent.role}: ${c}`, tags: [c.split(":")[0]] })),
    ens: {
      name: agent.name,
      resolved: !!view?.resolved,
      resolver: view?.resolver ?? null,
      address: view?.addr ?? null,
      consentVerified: view?.consent.ok ?? false,
      supportedChains: list("agent.supportedChains", agent.supportedChains),
      paymentAssets: list("agent.paymentAssets", agent.paymentAssets),
      status: view?.status ?? null,
    },
  });
}
