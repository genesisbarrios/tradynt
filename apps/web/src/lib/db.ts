import "server-only";
import { PgStore, postgresDb, publisherFromEnv, withAudit } from "@tradynt/agents";
import { UniswapApi, sepoliaClient } from "@tradynt/execution";
import type { PublicClient } from "viem";

// One Postgres pool per server process (survives dev hot reloads). Null until DATABASE_URL is set.
const g = globalThis as unknown as { __tradyntStore?: PgStore | null };

const a = globalThis as unknown as { __tradyntAudited?: Promise<PgStore | null> };

/** Plain store for reads. */
export function getStore(): PgStore | null {
  if (g.__tradyntStore === undefined) {
    g.__tradyntStore = process.env.DATABASE_URL ? new PgStore(postgresDb(process.env.DATABASE_URL)) : null;
  }
  return g.__tradyntStore;
}

/** Store for approval/submission writes: also records them in the audit trail (and on Hedera when configured). */
export function getAuditedStore(): Promise<PgStore | null> {
  a.__tradyntAudited ??= (async () => {
    const s = getStore();
    return s ? withAudit(s, await publisherFromEnv(process.env), { onError: (e) => console.error("audit publish failed", e) }) : null;
  })();
  return a.__tradyntAudited;
}

const e = globalThis as unknown as { __tradyntEvm?: PublicClient | null };

/** Sepolia read client for approval re-checks and receipt verification. Null until SEPOLIA_RPC_URL is set. */
export function getEvmClient(): PublicClient | null {
  if (e.__tradyntEvm === undefined) e.__tradyntEvm = process.env.SEPOLIA_RPC_URL ? sepoliaClient(process.env.SEPOLIA_RPC_URL) : null;
  return e.__tradyntEvm;
}

const u = globalThis as unknown as { __tradyntUniswap?: UniswapApi | null };

/** Uniswap API client for re-quoting collateral swaps at approval. Null until UNISWAP_API_KEY is set. */
export function getUniswap(): UniswapApi | null {
  if (u.__tradyntUniswap === undefined) u.__tradyntUniswap = process.env.UNISWAP_API_KEY ? new UniswapApi(process.env.UNISWAP_API_KEY) : null;
  return u.__tradyntUniswap;
}
