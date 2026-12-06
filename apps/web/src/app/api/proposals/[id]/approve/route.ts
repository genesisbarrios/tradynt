import { approveProposal } from "@tradynt/agents";
import { getAuditedStore, getEvmClient, getUniswap } from "@/lib/db";

// Approval gate: re-checks the proposal with a fresh quote for the connected wallet.
// Approving does not move funds; the user's wallet still has to sign the exact transactions.
export async function POST(req: Request, ctx: RouteContext<"/api/proposals/[id]/approve">) {
  const store = await getAuditedStore();
  if (!store) return Response.json({ ok: false, error: "Database not connected" }, { status: 503 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { wallet?: unknown };
  if (typeof body.wallet !== "string" || !/^(0\.0\.\d+|0x[0-9a-fA-F]{40})$/.test(body.wallet)) {
    return Response.json({ ok: false, error: "wallet must be a Hedera account id or 0x address" }, { status: 400 });
  }
  const r = await approveProposal(store, id, body.wallet, { evmClient: getEvmClient() ?? undefined, uniswap: getUniswap() });
  return Response.json({ ok: r.ok, checks: r.checks, status: r.proposal?.status ?? null }, { status: r.ok ? 200 : 409 });
}
