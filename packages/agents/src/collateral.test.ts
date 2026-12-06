import { describe, expect, it } from "vitest";
import { encodeFunctionData, parseEther, type Address, type PublicClient } from "viem";
import { SEPOLIA } from "@tradynt/shared";
import { SEPOLIA_UNIVERSAL_ROUTERS, UNIVERSAL_ROUTER_ABI, UniswapApi } from "@tradynt/execution";
import { MemoryStore } from "./store";
import { proposeCollateralSwap } from "./collateral";
import { approveProposal } from "./approval";

const WALLET = "0x1111111111111111111111111111111111111111" as Address;
const USDC = SEPOLIA.tokens.USDC as Address;
const NOW = 1_796_400_000;
const AMOUNT = parseEther("0.01");

function fakeClient(usdc: bigint, eth: bigint): PublicClient {
  return {
    readContract: async () => usdc,
    getBalance: async () => eth,
  } as unknown as PublicClient;
}

function fakeUniswap(outUsdc = 25_000_000n, impact = 0.2) {
  const f = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (url.endsWith("/quote")) {
      return Response.json({
        routing: "CLASSIC",
        quote: { chainId: SEPOLIA.chainId, input: { amount: body.amount, token: body.tokenIn }, output: { amount: outUsdc.toString(), token: USDC, minimumAmount: ((outUsdc * 995n) / 1000n).toString() }, priceImpact: impact, routeString: "ETH -> USDC" },
      });
    }
    if (url.endsWith("/swap")) {
      const data = encodeFunctionData({ abi: UNIVERSAL_ROUTER_ABI, functionName: "execute", args: ["0x0b00", ["0x", "0x"], BigInt(body.deadline as number)] });
      return Response.json({ swap: { to: SEPOLIA_UNIVERSAL_ROUTERS[0], from: WALLET, data, value: AMOUNT.toString(), chainId: SEPOLIA.chainId } });
    }
    return new Response("nope", { status: 404 });
  }) as unknown as typeof fetch;
  return new UniswapApi("k", f);
}

const base = (store: MemoryStore, client: PublicClient, uniswap = fakeUniswap()) => ({
  store, client, uniswap, agentId: "news", userAddress: WALLET, usdc: USDC, amountInWei: AMOUNT, minUsdc: 5, now: () => NOW,
});

describe("collateral swap (News Trader)", () => {
  it("skips when the wallet already holds enough USDC", async () => {
    const r = await proposeCollateralSwap(base(new MemoryStore(), fakeClient(10_000_000n, parseEther("1"))));
    expect(r.action).toBe("SKIP");
  });

  it("skips when ETH can't cover the swap plus gas", async () => {
    const r = await proposeCollateralSwap(base(new MemoryStore(), fakeClient(0n, parseEther("0.012"))));
    expect(r.action).toBe("SKIP");
    expect(r.reason).toMatch(/Needs/);
  });

  it("proposes ETH -> USDC, then approval re-checks with a fresh quote", async () => {
    const store = new MemoryStore();
    const client = fakeClient(1_000_000n, parseEther("1"));
    const r = await proposeCollateralSwap(base(store, client));
    expect(r.action).toBe("SWAP_FOR_COLLATERAL");
    expect(r.risk?.pass).toBe(true);
    expect(r.proposal?.venue).toBe("uniswap");
    expect(JSON.parse(r.proposal!.txPayload)).toHaveLength(1);

    // Only one open collateral proposal at a time.
    expect((await proposeCollateralSwap(base(store, client))).action).toBe("SKIP");

    const a = await approveProposal(store, r.proposal!.id, WALLET, { evmClient: client, uniswap: fakeUniswap(), now: () => NOW + 5 });
    expect(a.checks.filter((c) => !c.pass)).toEqual([]);
    expect(a.ok).toBe(true);
    expect(a.proposal?.status).toBe("approved");
  });

  it("approval fails if the fresh quote drops below the minimum", async () => {
    const store = new MemoryStore();
    const client = fakeClient(0n, parseEther("1"));
    const r = await proposeCollateralSwap(base(store, client));
    const a = await approveProposal(store, r.proposal!.id, WALLET, { evmClient: client, uniswap: fakeUniswap(20_000_000n), now: () => NOW + 5 });
    expect(a.ok).toBe(false);
    expect(a.checks.find((c) => c.name === "fresh_quote")?.pass).toBe(false);
  });

  it("risk engine blocks a high price impact swap", async () => {
    const r = await proposeCollateralSwap(base(new MemoryStore(), fakeClient(0n, parseEther("1")), fakeUniswap(25_000_000n, 7)));
    expect(r.proposal).toBeNull();
    expect(r.risk?.checks.find((c) => c.name === "price_impact")?.pass).toBe(false);
  });
});
