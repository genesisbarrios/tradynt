import { encodeFunctionData, keccak256, stringToBytes, toHex, type Address, type Hex } from "viem";
import { PERMISSIONED_RESOLVER_ABI } from "./contracts";

// Tradynt's agent identities and the records published for each.
// Standard keys (ENSIP-26): agent-context, agent-endpoint[a2a|web]. Tradynt-specific keys use the
// "agent." prefix for what the standard doesn't cover (status, capabilities, chains, consent).

export const PARENT_LABEL = "tradynt";
export const PARENT_NAME = `${PARENT_LABEL}.eth`;

export type AgentId = "momentum" | "news" | "risk";
export type AgentIdentity = {
  id: AgentId;
  label: string;
  name: string;
  role: string;
  network: string;
  description: string;
  capabilities: string[];
  supportedChains: string[]; // CAIP-2
  paymentAssets: string[]; // CAIP-19
  /** Env var holding the agent's own key (signs consent, updates agent.status). Risk has none. */
  keyEnv: string | null;
};

export const AGENTS: AgentIdentity[] = [
  {
    id: "momentum", label: "momentum", name: `momentum.${PARENT_NAME}`, role: "Momentum Trader", network: "Hedera testnet",
    description: "Reads SaucerSwap mainnet hourly candles, computes EMA20/50, RSI14, ATR14 and volume ratio, asks Claude to explain the setup, and proposes HBAR↔SAUCE swaps on testnet for a human to approve.",
    capabilities: ["market-data:saucerswap", "indicators:ema,rsi,atr,volume", "propose:swap"],
    supportedChains: ["hedera:testnet"], paymentAssets: ["hedera:testnet/token:0.0.15058", "hedera:testnet/token:0.0.1183558"],
    keyEnv: "ENS_MOMENTUM_AGENT_KEY",
  },
  {
    id: "news", label: "news", name: `news.${PARENT_NAME}`, role: "News Trader", network: "Ethereum Sepolia",
    description: "Reads breaking news, matches it to Polymarket questions, estimates YES/NO probability with Claude, and proposes positions on Tradynt's Sepolia market when the edge clears fees. Tops up USDC collateral through the Uniswap API.",
    capabilities: ["news:rss", "markets:polymarket-read", "propose:binary-position", "propose:uniswap-swap"],
    supportedChains: ["eip155:11155111"], paymentAssets: ["eip155:11155111/erc20:0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"],
    keyEnv: "ENS_NEWS_AGENT_KEY",
  },
  {
    id: "risk", label: "risk", name: `risk.${PARENT_NAME}`, role: "Risk Engine", network: "Shared",
    description: "Deterministic checks on every proposal (allocation, exposure, drawdown, slippage, impact, confidence, freshness, liquidity, duplicates, cooldown). No AI; its verdict is final.",
    capabilities: ["risk:evaluate", "risk:kill-switch"],
    supportedChains: ["hedera:testnet", "eip155:11155111"], paymentAssets: [],
    keyEnv: null,
  },
];

export const STATUS_KEY = "agent.status";
export const CONSENT_KEY = "agent.consent";

/** DNS wire-format name (what ENSv2 resolvers and the Universal Resolver take). */
export function dnsEncode(name: string): Hex {
  const parts = name.split(".").filter(Boolean);
  const bytes: number[] = [];
  for (const p of parts) {
    const b = stringToBytes(p);
    if (b.length === 0 || b.length > 255) throw new Error(`Invalid label "${p}"`);
    bytes.push(b.length, ...b);
  }
  bytes.push(0);
  return toHex(new Uint8Array(bytes));
}

/** The resolver resource a per-key setter permission applies to: keccak256(key). */
export const textResource = (key: string) => BigInt(keccak256(stringToBytes(key)));

export function agentContext(a: AgentIdentity, baseUrl: string): string {
  return [
    `# ${a.role} (${a.name})`,
    "",
    a.description,
    "",
    `Network: ${a.network}. Every trade is a proposal: a deterministic risk engine checks it and a human signs it in their own wallet. The agent holds no trading keys.`,
    "",
    `Agent card (A2A): ${baseUrl}/api/agents/${a.name}/agent-card`,
  ].join("\n");
}

/** Records written when the agent's resolver is created. */
export function agentRecords(a: AgentIdentity, opts: { baseUrl: string; consent?: string; status?: string }): [string, string][] {
  const r: [string, string][] = [
    ["description", a.description],
    ["url", `${opts.baseUrl}/agents`],
    ["agent-context", agentContext(a, opts.baseUrl)],
    ["agent-endpoint[a2a]", `${opts.baseUrl}/api/agents/${a.name}/agent-card`],
    ["agent-endpoint[web]", `${opts.baseUrl}/agents`],
    ["agent.type", a.id],
    ["agent.version", "1"],
    ["agent.capabilities", JSON.stringify(a.capabilities)],
    ["agent.supportedChains", JSON.stringify(a.supportedChains)],
    ["agent.paymentAssets", JSON.stringify(a.paymentAssets)],
    ["agent.registry", "tradynt"],
  ];
  if (opts.status) r.push([STATUS_KEY, opts.status]);
  if (opts.consent) r.push([CONSENT_KEY, opts.consent]);
  return r;
}

export const setTextCall = (name: string, key: string, value: string) =>
  encodeFunctionData({ abi: PERMISSIONED_RESOLVER_ABI, functionName: "setText", args: [dnsEncode(name), key, value] });

/** setAddress for coinType 60 (ETH); ENSv2 takes the raw 20 address bytes. */
export const setEthAddressCall = (name: string, addr: Address) =>
  encodeFunctionData({ abi: PERMISSIONED_RESOLVER_ABI, functionName: "setAddress", args: [dnsEncode(name), 60n, addr] });

/** The setter whose key-scoped permission grantSetterRoles() grants (the value is ignored). */
export const statusSetter = (name: string) => setTextCall(name, STATUS_KEY, "");

export type AgentStatus = { state: "running" | "paused" | "stopped"; lastTick: number; lastAction: string | null; updatedAt: number };
export const encodeStatus = (s: AgentStatus) => JSON.stringify(s);
export function parseStatus(v: string | null | undefined): AgentStatus | null {
  if (!v) return null;
  try {
    const s = JSON.parse(v) as AgentStatus;
    return typeof s.lastTick === "number" ? s : null;
  } catch {
    return null;
  }
}
