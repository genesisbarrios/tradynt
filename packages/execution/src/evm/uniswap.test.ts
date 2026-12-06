import { describe, expect, it } from "vitest";
import { decodeFunctionData, encodeFunctionData, erc20Abi, type Address, type Hex } from "viem";
import { SEPOLIA } from "@tradynt/shared";
import { decodeProposalPayload } from "../decode";
import {
  NATIVE_ETH, SEPOLIA_UNIVERSAL_ROUTERS, UNISWAP_PROXY, UNISWAP_PROXY_ABI, UNIVERSAL_ROUTER_ABI, UniswapApi,
  buildUniswapSwap, decodeUniswapSwap, describeCommands,
} from "./uniswap";

const WALLET = "0x1111111111111111111111111111111111111111" as Address;
const USDC = SEPOLIA.tokens.USDC as Address;
const WETH = SEPOLIA.tokens.WETH as Address;
const NOW = 1_796_400_000;

const urCalldata = (deadline = NOW + 600) =>
  encodeFunctionData({ abi: UNIVERSAL_ROUTER_ABI, functionName: "execute", args: ["0x0b00", ["0x", "0x"], BigInt(deadline)] });
const proxyCalldata = (deadline = NOW + 600) =>
  encodeFunctionData({ abi: UNISWAP_PROXY_ABI, functionName: "execute", args: [SEPOLIA_UNIVERSAL_ROUTERS[0]!, WETH, 10n ** 16n, "0x00", ["0x"], BigInt(deadline)] });

/** Fake Uniswap API: records requests, answers from the given handlers. */
function fakeApi(handlers: Record<string, (body: Record<string, unknown>) => unknown>) {
  const calls: { endpoint: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const endpoint = url.replace(/^.*\/v1/, "");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({ endpoint, body, headers: init.headers as Record<string, string> });
    const h = handlers[endpoint];
    if (!h) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(h(body)), { status: 200 });
  }) as unknown as typeof fetch;
  return { api: new UniswapApi("test-key", f), calls };
}

const quoteFor = (tokenIn: string, amount: string) => ({
  routing: "CLASSIC",
  quote: {
    chainId: SEPOLIA.chainId, input: { amount, token: tokenIn }, output: { amount: "25000000", token: USDC, minimumAmount: "24875000" },
    priceImpact: 0.2, routeString: "[V3] 100.00% = ETH -- 0.3% [0x..] --> USDC", quoteId: "q1", gasFeeUSD: "0.01",
  },
  permitData: null,
});

describe("Uniswap adapter", () => {
  it("names Universal Router commands", () => {
    expect(describeCommands("0x0b0004")).toEqual(["WRAP_ETH", "V3_SWAP_EXACT_IN", "SWEEP"]);
    expect(describeCommands("0x80")).toEqual(["V3_SWAP_EXACT_IN"]); // allow-revert bit ignored
  });

  it("decodes proxy and Universal Router swaps, rejects other targets", () => {
    expect(decodeUniswapSwap(UNISWAP_PROXY, proxyCalldata())?.target).toBe("proxy");
    expect(decodeUniswapSwap(SEPOLIA_UNIVERSAL_ROUTERS[1]!, urCalldata())?.args.commands).toBe("WRAP_ETH → V3_SWAP_EXACT_IN");
    expect(decodeUniswapSwap("0x2222222222222222222222222222222222222222", urCalldata())).toBeNull();
  });

  it("builds a native ETH -> USDC swap with no approval, sending the right headers", async () => {
    const amount = 10n ** 16n;
    const { api, calls } = fakeApi({
      "/quote": (b) => quoteFor(String(b.tokenIn), String(b.amount)),
      "/swap": () => ({ swap: { to: SEPOLIA_UNIVERSAL_ROUTERS[0], from: WALLET, data: urCalldata(), value: amount.toString(), chainId: SEPOLIA.chainId } }),
    });
    const s = await buildUniswapSwap(api, null, { wallet: WALLET, tokenIn: NATIVE_ETH, tokenOut: USDC, amountIn: amount, slippagePct: 0.5, now: NOW });
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]!.value).toBe(amount.toString());
    expect(s.minOut).toBe(24_875_000n);
    expect(s.expectedOut).toBe(25_000_000n);
    expect(calls.map((c) => c.endpoint)).toEqual(["/quote", "/swap"]);
    expect(calls[0]!.headers["x-permit2-disabled"]).toBe("true");
    expect(calls[0]!.headers["x-api-key"]).toBe("test-key");
    expect(calls[0]!.body).toMatchObject({ type: "EXACT_INPUT", tokenInChainId: SEPOLIA.chainId, slippageTolerance: 0.5, swapper: WALLET });
    expect(calls[1]!.body).toMatchObject({ deadline: NOW + 600 });

    // The stored payload decodes on the approval screen without errors.
    const payload = JSON.stringify(s.calls);
    const d = decodeProposalPayload({ chain: "sepolia", txPayload: payload, payloadHash: "x" });
    expect(d.steps[0]!.kind).toBe("UniswapSwap");
    expect(d.steps[0]!.error).toBeUndefined();
  });

  it("ERC-20 input: approves exactly the amount to the proxy (never the API's unlimited approval)", async () => {
    const amount = 10n ** 16n;
    const { api } = fakeApi({
      "/quote": (b) => quoteFor(String(b.tokenIn), String(b.amount)),
      "/swap": () => ({ swap: { to: UNISWAP_PROXY, from: WALLET, data: proxyCalldata(), value: "0", chainId: SEPOLIA.chainId } }),
      "/check_approval": () => ({ approval: { to: WETH, data: "0xdeadbeef", value: "0" }, cancel: null }),
    });
    const s = await buildUniswapSwap(api, null, { wallet: WALLET, tokenIn: WETH, tokenOut: USDC, amountIn: amount, slippagePct: 0.5, now: NOW });
    expect(s.calls).toHaveLength(2);
    const approve = decodeFunctionData({ abi: erc20Abi, data: s.calls[0]!.data as Hex });
    expect(approve.functionName).toBe("approve");
    expect(approve.args).toEqual([UNISWAP_PROXY, amount]);
  });

  it("rejects swaps aimed at an unknown contract", async () => {
    const { api } = fakeApi({
      "/quote": (b) => quoteFor(String(b.tokenIn), String(b.amount)),
      "/swap": () => ({ swap: { to: "0x2222222222222222222222222222222222222222", data: urCalldata(), value: "10000000000000000" } }),
    });
    await expect(buildUniswapSwap(api, null, { wallet: WALLET, tokenIn: NATIVE_ETH, tokenOut: USDC, amountIn: 10n ** 16n, slippagePct: 0.5, now: NOW }))
      .rejects.toThrow(/not the Uniswap proxy/);
  });

  it("rejects a swap that sends a different ETH value than the quote", async () => {
    const { api } = fakeApi({
      "/quote": (b) => quoteFor(String(b.tokenIn), String(b.amount)),
      "/swap": () => ({ swap: { to: SEPOLIA_UNIVERSAL_ROUTERS[0], data: urCalldata(), value: "1" } }),
    });
    await expect(buildUniswapSwap(api, null, { wallet: WALLET, tokenIn: NATIVE_ETH, tokenOut: USDC, amountIn: 10n ** 16n, slippagePct: 0.5, now: NOW }))
      .rejects.toThrow(/ETH value/);
  });

  it("rejects UniswapX routes and mismatched output tokens", async () => {
    const { api } = fakeApi({ "/quote": () => ({ ...quoteFor(NATIVE_ETH, "1"), routing: "DUTCH_V2" }) });
    await expect(buildUniswapSwap(api, null, { wallet: WALLET, tokenIn: NATIVE_ETH, tokenOut: USDC, amountIn: 1n, slippagePct: 0.5, now: NOW }))
      .rejects.toThrow(/CLASSIC/);
    const { api: api2 } = fakeApi({ "/quote": () => ({ ...quoteFor(NATIVE_ETH, "1"), quote: { ...quoteFor(NATIVE_ETH, "1").quote, output: { amount: "1", token: WETH } } }) });
    await expect(buildUniswapSwap(api2, null, { wallet: WALLET, tokenIn: NATIVE_ETH, tokenOut: USDC, amountIn: 1n, slippagePct: 0.5, now: NOW }))
      .rejects.toThrow(/output token/);
  });

  it("surfaces API errors", async () => {
    const { api } = fakeApi({});
    await expect(api.quote({ swapper: WALLET, tokenIn: NATIVE_ETH, tokenOut: USDC, amount: 1n, slippagePct: 0.5 })).rejects.toThrow(/404/);
  });
});
