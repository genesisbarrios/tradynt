import { connection } from "next/server";
import { ensSnapshot } from "@/lib/ens";

// Agent directory read model: resolved live from ENSv2 on Sepolia (cached 30s). Read-only.
export async function GET() {
  await connection();
  return Response.json(await ensSnapshot());
}
