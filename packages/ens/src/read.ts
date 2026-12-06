import {
  BaseError, ContractFunctionRevertedError, decodeFunctionResult, encodeFunctionData, namehash, zeroAddress,
  type Address, type PublicClient,
} from "viem";
import { SEPOLIA } from "@tradynt/shared";
import { AGENTS, CONSENT_KEY, PARENT_LABEL, PARENT_NAME, STATUS_KEY, dnsEncode, parseStatus, statusSetter, textResource, type AgentIdentity, type AgentStatus } from "./agents";
import { verifyConsent, type ConsentCheck } from "./consent";
import { PERMISSIONED_REGISTRY_ABI, PERMISSIONED_RESOLVER_ABI, PROFILE_ABI, RESOLVER_ROLES, UNIVERSAL_RESOLVER_ABI } from "./contracts";

// Live reads from Sepolia. Names resolve through the ENSv2 Universal Resolver, exactly as any
// ENS client would; nothing here comes from Tradynt's own database.

const UR = SEPOLIA.ensV2.universalResolverV2 as Address;

export const RECORD_KEYS = [
  "description", "url", "agent-context", "agent-endpoint[a2a]", "agent-endpoint[web]", "agent.type", "agent.version",
  "agent.capabilities", "agent.supportedChains", "agent.paymentAssets", "agent.registry", STATUS_KEY, CONSENT_KEY,
] as const;

async function resolveCall<T>(client: PublicClient, name: string, data: `0x${string}`, decode: (r: `0x${string}`) => T): Promise<{ value: T | null; resolver: Address | null }> {
  try {
    const [result, resolver] = await client.readContract({ address: UR, abi: UNIVERSAL_RESOLVER_ABI, functionName: "resolve", args: [dnsEncode(name), data] });
    return { value: decode(result), resolver };
  } catch {
    return { value: null, resolver: null };
  }
}

export async function resolveText(client: PublicClient, name: string, key: string): Promise<string | null> {
  const r = await resolveCall(client, name, encodeFunctionData({ abi: PROFILE_ABI, functionName: "text", args: [namehash(name), key] }),
    (d) => decodeFunctionResult({ abi: PROFILE_ABI, functionName: "text", data: d }));
  return r.value || null;
}

export async function resolveAddr(client: PublicClient, name: string): Promise<{ addr: Address | null; resolver: Address | null }> {
  const r = await resolveCall(client, name, encodeFunctionData({ abi: PROFILE_ABI, functionName: "addr", args: [namehash(name)] }),
    (d) => decodeFunctionResult({ abi: PROFILE_ABI, functionName: "addr", data: d }));
  return { addr: r.value && r.value !== zeroAddress ? r.value : null, resolver: r.resolver };
}

export type ParentState = { registered: boolean; owner: Address | null; expiry: number | null; subregistry: Address | null; resolver: Address | null };

export async function readParent(client: PublicClient): Promise<ParentState> {
  const reg = SEPOLIA.ensV2.ethRegistry as Address;
  const tokenId = await client.readContract({ address: reg, abi: PERMISSIONED_REGISTRY_ABI, functionName: "findTokenId", args: [PARENT_LABEL] });
  const [owner, expiry, subregistry, resolver] = await Promise.all([
    client.readContract({ address: reg, abi: PERMISSIONED_REGISTRY_ABI, functionName: "getOwner", args: [tokenId] }),
    client.readContract({ address: reg, abi: PERMISSIONED_REGISTRY_ABI, functionName: "getExpiry", args: [tokenId] }),
    client.readContract({ address: reg, abi: PERMISSIONED_REGISTRY_ABI, functionName: "getSubregistry", args: [PARENT_LABEL] }),
    client.readContract({ address: reg, abi: PERMISSIONED_REGISTRY_ABI, functionName: "getResolver", args: [PARENT_LABEL] }),
  ]);
  const live = owner !== zeroAddress && Number(expiry) > Math.floor(Date.now() / 1000);
  return {
    registered: live, owner: live ? owner : null, expiry: Number(expiry) || null,
    subregistry: subregistry !== zeroAddress ? subregistry : null, resolver: resolver !== zeroAddress ? resolver : null,
  };
}

export type AgentView = {
  agent: AgentIdentity;
  resolved: boolean;
  resolver: Address | null;
  addr: Address | null;
  records: Record<string, string | null>;
  status: AgentStatus | null;
  consent: ConsentCheck;
};

export async function readAgent(client: PublicClient, a: AgentIdentity): Promise<AgentView> {
  const [{ addr, resolver }, values] = await Promise.all([
    resolveAddr(client, a.name),
    Promise.all(RECORD_KEYS.map((k) => resolveText(client, a.name, k))),
  ]);
  const records = Object.fromEntries(RECORD_KEYS.map((k, i) => [k, values[i] ?? null]));
  const resolved = !!resolver || values.some((v) => v !== null);
  return {
    agent: a, resolved, resolver, addr, records, status: parseStatus(records[STATUS_KEY]),
    consent: await verifyConsent(a.name, records[CONSENT_KEY] ?? null, addr, SEPOLIA.chainId),
  };
}

export const readAllAgents = (client: PublicClient) => Promise.all(AGENTS.map((a) => readAgent(client, a)));

/** Result of simulating `account` writing agent.status on `target`'s resolver (eth_call, no gas). */
export type WriteProbe = { target: string; allowed: boolean; detail: string };

export async function probeStatusWrite(client: PublicClient, account: Address, target: { name: string; resolver: Address }): Promise<WriteProbe> {
  try {
    await client.simulateContract({
      address: target.resolver, abi: PERMISSIONED_RESOLVER_ABI, functionName: "setText",
      args: [dnsEncode(target.name), STATUS_KEY, "probe"], account,
    });
    return { target: target.name, allowed: true, detail: "Simulated write succeeds." };
  } catch (e) {
    const revert = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    const name = revert instanceof ContractFunctionRevertedError ? revert.data?.errorName : null;
    return { target: target.name, allowed: false, detail: name ? `Reverts with ${name}.` : `Reverts: ${(e as Error).message.split("\n")[0]}` };
  }
}

/** Does `account` hold ROLE_SET_TEXT for agent.status (key-scoped) on this resolver? */
export async function hasStatusRole(client: PublicClient, resolver: Address, account: Address): Promise<boolean> {
  return client.readContract({ address: resolver, abi: PERMISSIONED_RESOLVER_ABI, functionName: "hasRoles", args: [textResource(STATUS_KEY), RESOLVER_ROLES.SET_TEXT, account] });
}

export { PARENT_NAME, statusSetter };
