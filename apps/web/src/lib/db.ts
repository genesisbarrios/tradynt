import "server-only";
import { PgStore, postgresDb } from "@tradynt/agents";
import { sepoliaClient } from "@tradynt/execution";
import type { PublicClient } from "viem";

// One Postgres pool per server process (survives dev hot reloads). Null until DATABASE_URL is set.
const g = globalThis as unknown as { __tradyntStore?: PgStore | null };

export function getStore(): PgStore | null {
  if (g.__tradyntStore === undefined) {
    g.__tradyntStore = process.env.DATABASE_URL ? new PgStore(postgresDb(process.env.DATABASE_URL)) : null;
  }
  return g.__tradyntStore;
}

const e = globalThis as unknown as { __tradyntEvm?: PublicClient | null };

/** Sepolia read client for approval re-checks and receipt verification. Null until SEPOLIA_RPC_URL is set. */
export function getEvmClient(): PublicClient | null {
  if (e.__tradyntEvm === undefined) e.__tradyntEvm = process.env.SEPOLIA_RPC_URL ? sepoliaClient(process.env.SEPOLIA_RPC_URL) : null;
  return e.__tradyntEvm;
}
