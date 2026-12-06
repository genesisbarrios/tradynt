// Tradynt worker (Railway): runs the agents on a schedule. It never signs trades; every
// passing trade is stored as an unsigned proposal for the user to approve in the web app.
//
// Env (all optional; missing pieces disable the matching agent instead of crashing):
//   DATABASE_URL            Supabase Postgres connection string (else in-memory, for local runs)
//   ANTHROPIC_API_KEY       Claude; without it a rule-based analyst (no AI) is used
//   HEDERA_USER_ACCOUNT_ID  user's HashPack account (0.0.x)           -> Momentum Trader
//   SEPOLIA_RPC_URL, BINARY_MARKET_ADDRESS, SEPOLIA_USER_ADDRESS        -> News Trader
//   HEDERA_OPERATOR_ID, HEDERA_OPERATOR_KEY, HEDERA_AUDIT_TOPIC_ID -> audit hashes published to HCS
//   UNISWAP_API_KEY                                                    -> News Trader proposes ETH->USDC collateral swaps
//   NEWS_COLLATERAL_ETH (0.01), NEWS_MIN_USDC (5)                      -> swap size, and the USDC balance that triggers it
//   MOMENTUM_INTERVAL_SEC (300), NEWS_INTERVAL_SEC (600)
//   ENS_MOMENTUM_AGENT_KEY, ENS_NEWS_AGENT_KEY (+ SEPOLIA_RPC_URL)     -> each agent publishes its agent.status ENS record
//   ENS_STATUS_INTERVAL_SEC (1800)                                     -> at most one status write per agent per interval
// Flags: --once runs each enabled agent one time and exits.
import { isAddress, parseEther, type Address } from "viem";
import { MemoryStore, PgStore, postgresDb, publisherFromEnv, tickMomentum, tickNews, withAudit, type Store } from "@tradynt/agents";
import { ClaudeAnalyst, RuleAnalyst, type Analyst } from "@tradynt/llm";
import { UniswapApi, sepoliaClient } from "@tradynt/execution";
import { AGENTS, EnsStatusUpdater } from "@tradynt/ens";

const env = process.env;
const once = process.argv.includes("--once");
const log = (agent: string, msg: string, extra?: unknown) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), agent, msg, ...(extra ? { extra } : {}) }));

const db = env.DATABASE_URL ? postgresDb(env.DATABASE_URL) : null;
const publisher = await publisherFromEnv(env);
const store: Store = withAudit(db ? new PgStore(db) : new MemoryStore(), publisher, {
  onError: (e) => log("audit", "publish failed", { error: e instanceof Error ? e.message : String(e) }),
});
if (!db) log("worker", "DATABASE_URL not set: using in-memory store (proposals are not visible to the web app)");
log("audit", publisher ? `publishing to Hedera topic ${publisher.topicId}` : "HEDERA_OPERATOR_ID/KEY/AUDIT_TOPIC_ID not set: audit hashes recorded locally only");

const analyst: Analyst = env.ANTHROPIC_API_KEY ? new ClaudeAnalyst() : new RuleAnalyst();
if (!env.ANTHROPIC_API_KEY) log("worker", "ANTHROPIC_API_KEY not set: using rule-based analyst (no AI). Momentum trades on rule confidence; News Trader proposes no positions");

type Job = { name: string; intervalSec: number; run: () => Promise<unknown> };
const jobs: Job[] = [];

// ENS agent.status: written with each agent's scoped key (it can set only that record on its own resolver).
const ensStatus = new Map<string, EnsStatusUpdater>();
if (env.SEPOLIA_RPC_URL) {
  const client = sepoliaClient(env.SEPOLIA_RPC_URL);
  for (const a of AGENTS) {
    const key = a.keyEnv ? env[a.keyEnv] : undefined;
    if (key) ensStatus.set(a.id, new EnsStatusUpdater(client, a, key as `0x${string}`, { rpcUrl: env.SEPOLIA_RPC_URL, minIntervalSec: Number(env.ENS_STATUS_INTERVAL_SEC ?? 1800) }));
  }
}
log("ens", ensStatus.size ? `status updates for ${[...ensStatus.keys()].join(", ")}` : "no ENS agent keys set: agent.status records are not updated");

async function publishStatus(agentId: string, lastAction: string | null) {
  const u = ensStatus.get(agentId);
  if (!u) return;
  const r = await u.update({ state: stopping ? "stopped" : "running", lastTick: Math.floor(Date.now() / 1000), lastAction });
  if (r.reason !== "rate-limited") log(agentId, r.written ? "ens status written" : "ens status not written", { reason: r.reason, hash: r.hash });
}

const hederaUser = env.HEDERA_USER_ACCOUNT_ID;
if (hederaUser && /^0\.0\.\d+$/.test(hederaUser)) {
  jobs.push({
    name: "momentum",
    intervalSec: Number(env.MOMENTUM_INTERVAL_SEC ?? 300),
    run: async () => {
      const r = await tickMomentum({ store, analyst, userAccountId: hederaUser });
      return {
        decisionId: r.decisionId, signal: r.snapshot?.signal ?? null, regime: r.snapshot?.regime ?? null, action: r.action,
        analysisError: r.analysisError, riskPass: r.risk?.pass ?? null, failed: r.risk?.checks.filter((c) => !c.pass).map((c) => c.name),
        proposal: r.proposal?.id ?? null, notes: r.notes,
      };
    },
  });
} else {
  log("momentum", "disabled: HEDERA_USER_ACCOUNT_ID must be a Hedera account id like 0.0.12345");
}

const market = env.BINARY_MARKET_ADDRESS;
const sepoliaUser = env.SEPOLIA_USER_ADDRESS;
if (env.SEPOLIA_RPC_URL && market && isAddress(market) && sepoliaUser && isAddress(sepoliaUser)) {
  const client = sepoliaClient(env.SEPOLIA_RPC_URL);
  const uniswap = env.UNISWAP_API_KEY ? new UniswapApi(env.UNISWAP_API_KEY) : null;
  if (!uniswap) log("news", "UNISWAP_API_KEY not set: no collateral swaps (the agent can't top up USDC)");
  const collateral = { amountInWei: parseEther(env.NEWS_COLLATERAL_ETH ?? "0.01"), minUsdc: Number(env.NEWS_MIN_USDC ?? 5) };
  jobs.push({
    name: "news",
    intervalSec: Number(env.NEWS_INTERVAL_SEC ?? 600),
    run: async () => {
      const r = await tickNews({ store, analyst, client, marketAddress: market as Address, userAddress: sepoliaUser as Address, uniswap, collateral });
      return {
        headlines: r.headlinesConsidered, llmCalls: r.llmCalls, notes: r.notes,
        collateral: r.collateral ? { action: r.collateral.action, reason: r.collateral.reason, proposal: r.collateral.proposal?.id ?? null } : null,
        estimates: r.estimates.map((e) => ({
          market: e.market.id, action: e.action, riskPass: e.risk?.pass ?? null, proposal: e.proposal?.id ?? null, error: e.analysisError,
        })),
      };
    },
  });
} else {
  log("news", "disabled: needs SEPOLIA_RPC_URL, BINARY_MARKET_ADDRESS and SEPOLIA_USER_ADDRESS");
}

// One run per job at a time; a slow tick delays the next instead of overlapping.
let stopping = false;
const timers: NodeJS.Timeout[] = [];

async function runJob(j: Job) {
  const started = Date.now();
  try {
    const out = await j.run();
    log(j.name, "tick", { ms: Date.now() - started, ...((out as object) ?? {}) });
    await publishStatus(j.name, summarize(out));
  } catch (e) {
    log(j.name, "tick failed", { ms: Date.now() - started, error: e instanceof Error ? e.message : String(e) });
    await publishStatus(j.name, "last tick failed");
  }
}

function summarize(out: unknown): string | null {
  const o = (out ?? {}) as { action?: string; signal?: string | null; proposal?: string | null; estimates?: { proposal: string | null }[]; headlines?: number };
  if (o.action) return `${o.signal ?? "no signal"} → ${o.action}${o.proposal ? " (proposal awaiting approval)" : ""}`;
  if (o.estimates) {
    const n = o.estimates.filter((e) => e.proposal).length;
    return `${o.headlines ?? 0} headlines, ${o.estimates.length} markets checked, ${n} proposal${n === 1 ? "" : "s"}`;
  }
  return null;
}

function schedule(j: Job) {
  const loop = async () => {
    if (stopping) return;
    await runJob(j);
    if (!stopping) timers.push(setTimeout(loop, j.intervalSec * 1000));
  };
  void loop();
}

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log("worker", `stopping (${signal})`);
  timers.forEach(clearTimeout);
  await db?.close?.();
  process.exit(0);
}

if (jobs.length === 0) log("worker", "no agents enabled; set the env vars above");

if (once) {
  for (const j of jobs) await runJob(j);
  await db?.close?.();
} else {
  log("worker", "started", { jobs: jobs.map((j) => `${j.name}/${j.intervalSec}s`) });
  for (const j of jobs) schedule(j);
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  if (jobs.length === 0) setInterval(() => {}, 1 << 30); // stay up so Railway doesn't crash-loop
}
