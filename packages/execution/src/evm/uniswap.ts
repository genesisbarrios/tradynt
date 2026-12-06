import { decodeFunctionData, encodeFunctionData, erc20Abi, getAddress, isAddressEqual, parseAbi, parseEventLogs, type Address, type Hex, type PublicClient } from "viem";
import { SEPOLIA } from "@tradynt/shared";
import type { UnsignedEvmCall } from "./binaryMarket";

// Uniswap API (Trading API) adapter for Sepolia swaps.
//
// Uses the proxy-approval flow (`x-permit2-disabled: true`): no Permit2 signature is folded into the
// calldata, so the server can store the exact transactions before the user approves them, and the
// approval page can decode them. ERC-20 input needs a plain approve to the Uniswap proxy (we always
// build an exact-amount approve, never the API's default unlimited one). Native ETH input needs none.
//
// Docs: https://developers.uniswap.org/docs/trading/swapping-api/concepts/no-permit2-workflow

export const UNISWAP_API_URL = "https://trade-api.gateway.uniswap.org/v1";
export const NATIVE_ETH = "0x0000000000000000000000000000000000000000" as Address;

/** Uniswap's proxy for the no-Permit2 flow (same CREATE2 address on every chain). */
export const UNISWAP_PROXY = getAddress("0x0000000085E102724e78eCd2F45DC9cA239Affad");
/** Universal Router deployments on Sepolia (developers.uniswap.org/docs/protocols/v4/deployments). */
export const SEPOLIA_UNIVERSAL_ROUTERS = [
  "0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b",
  "0x7dfd4f31be6814d2906bde155c3e1b146eac1468",
  "0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3",
].map((a) => getAddress(a));

export const UNISWAP_PROXY_ABI = parseAbi([
  "function execute(address router, address token, uint256 amount, bytes commands, bytes[] inputs, uint256 deadline)",
]);
export const UNIVERSAL_ROUTER_ABI = parseAbi([
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
]);

/** Universal Router command bytes (low 6 bits; the top bit is "allow revert"). */
const COMMANDS: Record<number, string> = {
  0x00: "V3_SWAP_EXACT_IN", 0x01: "V3_SWAP_EXACT_OUT", 0x02: "PERMIT2_TRANSFER_FROM", 0x03: "PERMIT2_PERMIT_BATCH",
  0x04: "SWEEP", 0x05: "TRANSFER", 0x06: "PAY_PORTION", 0x08: "V2_SWAP_EXACT_IN", 0x09: "V2_SWAP_EXACT_OUT",
  0x0a: "PERMIT2_PERMIT", 0x0b: "WRAP_ETH", 0x0c: "UNWRAP_WETH", 0x0d: "PERMIT2_TRANSFER_FROM_BATCH", 0x0e: "BALANCE_CHECK_ERC20",
  0x10: "V4_SWAP", 0x11: "V3_POSITION_MANAGER_PERMIT", 0x12: "V3_POSITION_MANAGER_CALL", 0x13: "V4_INITIALIZE_POOL",
  0x14: "V4_POSITION_MANAGER_CALL", 0x21: "EXECUTE_SUB_PLAN",
};

export function describeCommands(commands: Hex): string[] {
  const hex = commands.replace(/^0x/, "");
  const out: string[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    const b = parseInt(hex.slice(i, i + 2), 16);
    out.push(COMMANDS[b & 0x3f] ?? `0x${(b & 0x3f).toString(16).padStart(2, "0")}`);
  }
  return out;
}

export type UniswapSwapTarget = "proxy" | "universal-router";

/** Decodes a swap transaction aimed at the proxy or a Sepolia Universal Router. Null if it's neither. */
export function decodeUniswapSwap(to: string, data: Hex): { target: UniswapSwapTarget; args: Record<string, string> } | null {
  let addr: Address;
  try { addr = getAddress(to); } catch { return null; }
  if (isAddressEqual(addr, UNISWAP_PROXY)) {
    const d = decodeFunctionData({ abi: UNISWAP_PROXY_ABI, data });
    const [router, token, amount, commands, inputs, deadline] = d.args;
    return {
      target: "proxy",
      args: { router, token, amount: amount.toString(), commands: describeCommands(commands).join(" → "), inputs: String(inputs.length), deadline: deadline.toString() },
    };
  }
  if (SEPOLIA_UNIVERSAL_ROUTERS.some((r) => isAddressEqual(r, addr))) {
    const d = decodeFunctionData({ abi: UNIVERSAL_ROUTER_ABI, data });
    const [commands, inputs, deadline] = d.args;
    return { target: "universal-router", args: { commands: describeCommands(commands).join(" → "), inputs: String(inputs.length), deadline: deadline.toString() } };
  }
  return null;
}

type Tx = { to: string; from?: string; data: string; value: string; chainId?: number };
export type UniswapQuote = {
  routing: string;
  quote: {
    input?: { amount: string; token: string };
    output?: { amount: string; token: string; minimumAmount?: string };
    aggregatedOutputs?: { token: string; amount: string; minAmount?: string; recipient?: string }[];
    priceImpact?: number;
    slippage?: number;
    routeString?: string;
    gasFeeUSD?: string;
    quoteId?: string;
    chainId?: number;
    [k: string]: unknown;
  };
  permitData?: unknown;
  [k: string]: unknown;
};

export class UniswapApiError extends Error {
  constructor(public status: number, public body: string, endpoint: string) {
    super(`Uniswap API ${endpoint} failed (${status}): ${body.slice(0, 300)}`);
  }
}

export class UniswapApi {
  constructor(
    private apiKey: string,
    private fetchImpl: typeof fetch = fetch,
    private baseUrl = UNISWAP_API_URL,
  ) {
    if (!apiKey) throw new Error("UNISWAP_API_KEY is not set");
  }

  private async post<T>(endpoint: string, body: unknown): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}${endpoint}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
        "x-permit2-disabled": "true",
        // Attribution: an agent proposes, a human approves and signs every swap.
        "x-agent-info": JSON.stringify({ decision_origin: "human_mediated", integration_name: "tradynt" }),
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new UniswapApiError(res.status, text, endpoint);
    return JSON.parse(text) as T;
  }

  checkApproval(p: { walletAddress: Address; token: Address; amount: bigint; tokenOut?: Address; chainId?: number }) {
    return this.post<{ approval: Tx | null; cancel: Tx | null }>("/check_approval", {
      walletAddress: p.walletAddress, token: p.token, amount: p.amount.toString(), chainId: p.chainId ?? SEPOLIA.chainId,
      ...(p.tokenOut ? { tokenOut: p.tokenOut, tokenOutChainId: p.chainId ?? SEPOLIA.chainId } : {}),
    });
  }

  quote(p: { swapper: Address; tokenIn: Address; tokenOut: Address; amount: bigint; slippagePct: number; chainId?: number }) {
    const chainId = p.chainId ?? SEPOLIA.chainId;
    return this.post<UniswapQuote>("/quote", {
      type: "EXACT_INPUT", amount: p.amount.toString(), tokenInChainId: chainId, tokenOutChainId: chainId,
      tokenIn: p.tokenIn, tokenOut: p.tokenOut, swapper: p.swapper, slippageTolerance: p.slippagePct,
      routingPreference: "BEST_PRICE", protocols: ["V2", "V3", "V4"],
    });
  }

  swap(quote: UniswapQuote["quote"], deadline: number) {
    return this.post<{ swap: Tx }>("/swap", { quote, deadline, simulateTransaction: true, safetyMode: "SAFE" });
  }
}

export type CollateralSwap = {
  calls: UnsignedEvmCall[];
  amountIn: bigint;
  expectedOut: bigint;
  minOut: bigint;
  priceImpactPct: number | null;
  route: string;
  quoteId: string | null;
  gasFeeUsd: string | null;
  quotedAt: number;
  deadline: number;
};

/**
 * Quote and build an exact-input swap for the user's wallet. Returns the calls to sign in order:
 * an exact-amount approve to the proxy when an ERC-20 allowance is short, then the swap.
 * Every field the API returns is checked before it becomes a proposal.
 */
export async function buildUniswapSwap(api: UniswapApi, client: PublicClient | null, p: {
  wallet: Address; tokenIn: Address; tokenOut: Address; amountIn: bigint; slippagePct: number; deadlineSec?: number; now?: number;
  labels?: { in: string; out: string; outDecimals: number; inDecimals: number };
}): Promise<CollateralSwap> {
  const now = p.now ?? Math.floor(Date.now() / 1000);
  const native = isAddressEqual(p.tokenIn, NATIVE_ETH);
  const q = await api.quote({ swapper: p.wallet, tokenIn: p.tokenIn, tokenOut: p.tokenOut, amount: p.amountIn, slippagePct: p.slippagePct });
  if (q.routing !== "CLASSIC") throw new Error(`Expected a CLASSIC (AMM) route, got ${q.routing}`);
  if (q.quote.chainId !== undefined && q.quote.chainId !== SEPOLIA.chainId) throw new Error(`Quote is for chain ${q.quote.chainId}`);
  const out = q.quote.output;
  if (!out || !isAddressEqual(out.token as Address, p.tokenOut)) throw new Error("Quote output token does not match");
  if (q.quote.input && BigInt(q.quote.input.amount) !== p.amountIn) throw new Error("Quote input amount does not match");
  const expectedOut = BigInt(out.amount);
  const minOut = BigInt(out.minimumAmount ?? q.quote.aggregatedOutputs?.find((o) => isAddressEqual(o.token as Address, p.tokenOut))?.minAmount ?? out.amount);

  const deadline = now + (p.deadlineSec ?? 600);
  const { swap } = await api.swap(q.quote, deadline);
  if (swap.chainId !== undefined && swap.chainId !== SEPOLIA.chainId) throw new Error(`Swap is for chain ${swap.chainId}`);
  if (swap.from && !isAddressEqual(swap.from as Address, p.wallet)) throw new Error("Swap is from a different wallet");
  const decoded = decodeUniswapSwap(swap.to, swap.data as Hex);
  if (!decoded) throw new Error(`Swap targets ${swap.to}, which is not the Uniswap proxy or a Sepolia Universal Router`);
  const value = BigInt(swap.value || "0");
  if (native ? value !== p.amountIn : value !== 0n) throw new Error(`Unexpected ETH value ${value} on the swap`);
  if (Number(decoded.args.deadline) > deadline + 60) throw new Error("Swap deadline is later than requested");

  const fmt = (v: bigint, d: number) => (Number(v) / 10 ** d).toLocaleString("en-US", { maximumFractionDigits: 6 });
  const l = p.labels ?? { in: native ? "ETH" : p.tokenIn, out: p.tokenOut, inDecimals: 18, outDecimals: 6 };
  const calls: UnsignedEvmCall[] = [];
  if (!native) {
    // Ask the API (as documented), but always approve exactly this amount ourselves.
    const a = await api.checkApproval({ walletAddress: p.wallet, token: p.tokenIn, amount: p.amountIn, tokenOut: p.tokenOut });
    const allowance = client ? await client.readContract({ address: p.tokenIn, abi: erc20Abi, functionName: "allowance", args: [p.wallet, UNISWAP_PROXY] }) : null;
    if (a.approval || (allowance !== null && allowance < p.amountIn)) {
      calls.push({
        chainId: SEPOLIA.chainId, to: p.tokenIn, value: "0",
        data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [UNISWAP_PROXY, p.amountIn] }),
        description: `Allow the Uniswap proxy to spend exactly ${fmt(p.amountIn, l.inDecimals)} ${l.in}`,
      });
    }
  }
  calls.push({
    chainId: SEPOLIA.chainId, to: getAddress(swap.to), data: swap.data as Hex, value: value.toString(),
    description: `Swap ${fmt(p.amountIn, l.inDecimals)} ${l.in} for at least ${fmt(minOut, l.outDecimals)} ${l.out} on Uniswap`,
  });
  return {
    calls, amountIn: p.amountIn, expectedOut, minOut, priceImpactPct: typeof q.quote.priceImpact === "number" ? q.quote.priceImpact : null,
    route: q.quote.routeString ?? "", quoteId: q.quote.quoteId ?? null, gasFeeUsd: q.quote.gasFeeUSD ?? null, quotedAt: now, deadline,
  };
}

/** Confirms the swap on-chain: sent by the wallet to the approved target, succeeded, and delivered ≥ minOut of tokenOut. */
export async function verifyUniswapSwap(client: PublicClient, hash: Hex, p: { wallet: Address; to: Address; tokenOut: Address; minOut: bigint }) {
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.waitForTransactionReceipt({ hash, timeout: 120_000 })]);
  const logs = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs })
    .filter((l) => isAddressEqual(l.address, p.tokenOut) && isAddressEqual(l.args.to, p.wallet));
  const received = logs.reduce((s, l) => s + l.args.value, 0n);
  const ok = receipt.status === "success" && isAddressEqual(tx.from, p.wallet) && !!tx.to && isAddressEqual(tx.to, p.to) && received >= p.minOut;
  return { ok, received, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed, status: receipt.status };
}
