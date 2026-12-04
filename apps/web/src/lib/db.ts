import "server-only";
import { PgStore, postgresDb } from "@tradynt/agents";

// One Postgres pool per server process (survives dev hot reloads). Null until DATABASE_URL is set.
const g = globalThis as unknown as { __tradyntStore?: PgStore | null };

export function getStore(): PgStore | null {
  if (g.__tradyntStore === undefined) {
    g.__tradyntStore = process.env.DATABASE_URL ? new PgStore(postgresDb(process.env.DATABASE_URL)) : null;
  }
  return g.__tradyntStore;
}
