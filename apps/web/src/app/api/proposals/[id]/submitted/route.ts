import { recordSubmission } from "@tradynt/agents";
import { getAuditedStore, getEvmClient } from "@/lib/db";

// The wallet reports what it submitted; the server verifies it on-chain itself.
export async function POST(req: Request, ctx: RouteContext<"/api/proposals/[id]/submitted">) {
  const store = await getAuditedStore();
  if (!store) return Response.json({ ok: false, error: "Database not connected" }, { status: 503 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { transactionIds?: unknown; txHashes?: unknown };
  const strings = (v: unknown, re: RegExp) => (Array.isArray(v) && v.length > 0 && v.length <= 5 && v.every((x) => typeof x === "string" && re.test(x)) ? (v as string[]) : undefined);
  const transactionIds = strings(body.transactionIds, /^0\.0\.\d+@\d+\.\d+$/);
  const txHashes = strings(body.txHashes, /^0x[0-9a-fA-F]{64}$/) as `0x${string}`[] | undefined;
  if (!transactionIds && !txHashes) return Response.json({ ok: false, error: "transactionIds or txHashes required" }, { status: 400 });
  const r = await recordSubmission(store, id, { transactionIds, txHashes }, { evmClient: getEvmClient() ?? undefined });
  return Response.json(r, { status: r.ok ? 200 : r.status === "submitted" ? 202 : 409 });
}
