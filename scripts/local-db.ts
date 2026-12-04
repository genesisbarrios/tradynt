// Local Postgres for development before Supabase is set up: in-process PGlite with the real
// migration applied, served over the Postgres wire protocol. Data lives in memory only.
// Usage: pnpm exec tsx scripts/local-db.ts   then   DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const port = Number(process.env.LOCAL_DB_PORT ?? 54329);
const db = await PGlite.create();
await db.exec(readFileSync(new URL("../supabase/migrations/0001_init.sql", import.meta.url), "utf8"));
const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1" });
await server.start();
console.log(`Local Postgres ready (migration applied). DATABASE_URL=postgres://postgres@127.0.0.1:${port}/postgres`);
const stop = async () => { await server.stop(); await db.close(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
