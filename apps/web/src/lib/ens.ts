import "server-only";
import { AGENTS, PARENT_NAME, probeStatusWrite, readAllAgents, readParent, type AgentView, type ParentState, type WriteProbe } from "@tradynt/ens";
import { getEvmClient } from "./db";

export type EnsSnapshot = {
  connected: boolean;
  parentName: string;
  parent: ParentState | null;
  agents: AgentView[];
  /** Simulated agent.status writes by each agent's own address against every agent resolver. */
  probes: (WriteProbe & { from: string })[];
  readAt: number;
  error?: string;
};

// Sepolia reads are ~40 eth_calls per snapshot; share one result for 30s across requests.
const TTL_MS = 30_000;
const g = globalThis as unknown as { __tradyntEns?: { at: number; p: Promise<EnsSnapshot> } };

async function load(): Promise<EnsSnapshot> {
  const client = getEvmClient();
  const base = { parentName: PARENT_NAME, readAt: Date.now() };
  if (!client) return { ...base, connected: false, parent: null, agents: [], probes: [] };
  try {
    const [parent, agents] = await Promise.all([readParent(client), readAllAgents(client)]);
    const withAddr = agents.filter((a) => a.addr);
    const targets = agents.filter((a) => a.resolver);
    const probes = (
      await Promise.all(withAddr.flatMap((from) => targets.map(async (t) => ({
        from: from.agent.name, ...(await probeStatusWrite(client, from.addr!, { name: t.agent.name, resolver: t.resolver! })),
      }))))
    );
    return { ...base, connected: true, parent, agents, probes };
  } catch (e) {
    return { ...base, connected: true, parent: null, agents: [], probes: [], error: (e as Error).message.split("\n")[0] };
  }
}

export function ensSnapshot(): Promise<EnsSnapshot> {
  const c = g.__tradyntEns;
  if (c && Date.now() - c.at < TTL_MS) return c.p;
  const p = load();
  g.__tradyntEns = { at: Date.now(), p };
  return p;
}

export const findAgent = (name: string) => AGENTS.find((a) => a.name === name.toLowerCase());
