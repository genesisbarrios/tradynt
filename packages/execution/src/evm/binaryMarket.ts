import { createPublicClient, encodeFunctionData, erc20Abi, http, parseAbi, parseEventLogs, type Address, type Hex, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { SEPOLIA } from "@tradynt/shared";

// Tradynt's Sepolia BinaryMarket (contracts/contracts/BinaryMarket.sol).
// Reads go through a public RPC; writes are returned as unsigned calls for the user's wallet.

export const BINARY_MARKET_ABI = parseAbi([
  "struct Market { string question; string referenceId; uint64 closesAt; uint256 yesReserve; uint256 noReserve; uint256 feesCollected; uint8 outcome; }",
  "function marketCount() view returns (uint256)",
  "function getMarket(uint256 id) view returns (Market)",
  "function quoteBuy(uint256 id, bool yes, uint256 collateralIn) view returns (uint256 sharesOut, uint256 fee)",
  "function buy(uint256 id, bool yes, uint256 collateralIn, uint256 minShares) returns (uint256 sharesOut)",
  "function redeem(uint256 id) returns (uint256 payout)",
  "function yesShares(uint256 id, address user) view returns (uint256)",
  "function noShares(uint256 id, address user) view returns (uint256)",
  "function collateral() view returns (address)",
  "event Bought(uint256 indexed id, address indexed buyer, bool yes, uint256 collateralIn, uint256 sharesOut, uint256 fee)",
]);

export const OUTCOMES = ["Unresolved", "Yes", "No", "Invalid"] as const;

export type OnchainMarket = {
  id: number;
  question: string;
  referenceId: string; // Polymarket market id
  closesAt: number;
  yesReserve: bigint;
  noReserve: bigint;
  feesCollected: bigint;
  outcome: (typeof OUTCOMES)[number];
};

/** A transaction for the user's wallet to sign. Never signed server-side. */
export type UnsignedEvmCall = { chainId: number; to: Address; data: Hex; value: string; description: string }; // value in wei

export function sepoliaClient(rpcUrl = process.env.SEPOLIA_RPC_URL): PublicClient {
  return createPublicClient({ chain: sepolia, transport: http(rpcUrl) }) as PublicClient;
}

export async function readMarket(client: PublicClient, market: Address, id: number): Promise<OnchainMarket> {
  const m = await client.readContract({ address: market, abi: BINARY_MARKET_ABI, functionName: "getMarket", args: [BigInt(id)] });
  return {
    id, question: m.question, referenceId: m.referenceId, closesAt: Number(m.closesAt),
    yesReserve: m.yesReserve, noReserve: m.noReserve, feesCollected: m.feesCollected, outcome: OUTCOMES[m.outcome] ?? "Invalid",
  };
}

export async function listMarkets(client: PublicClient, market: Address): Promise<OnchainMarket[]> {
  const n = Number(await client.readContract({ address: market, abi: BINARY_MARKET_ABI, functionName: "marketCount" }));
  return Promise.all(Array.from({ length: n }, (_, i) => readMarket(client, market, i)));
}

/** On-chain quote; the agent compares it with the TS mirror before proposing. */
export async function quoteMarketBuy(client: PublicClient, market: Address, id: number, yes: boolean, collateralIn: bigint) {
  const [sharesOut, fee] = await client.readContract({ address: market, abi: BINARY_MARKET_ABI, functionName: "quoteBuy", args: [BigInt(id), yes, collateralIn] });
  return { sharesOut, fee, quotedAt: Math.floor(Date.now() / 1000) };
}

export async function collateralOf(client: PublicClient, market: Address): Promise<Address> {
  return client.readContract({ address: market, abi: BINARY_MARKET_ABI, functionName: "collateral" });
}

export async function usdcState(client: PublicClient, owner: Address, spender: Address, token: Address = SEPOLIA.tokens.USDC as Address) {
  const [balance, allowance] = await Promise.all([
    client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] }),
    client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] }),
  ]);
  return { balance, allowance };
}

/** Exact-amount approval (never unlimited). */
export function buildUsdcApprove(spender: Address, amount: bigint, token: Address = SEPOLIA.tokens.USDC as Address): UnsignedEvmCall {
  return {
    chainId: SEPOLIA.chainId, to: token, value: "0",
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
    description: `Allow the market to spend ${Number(amount) / 1e6} USDC`,
  };
}

export function buildMarketBuy(market: Address, id: number, yes: boolean, collateralIn: bigint, minShares: bigint): UnsignedEvmCall {
  return {
    chainId: SEPOLIA.chainId, to: market, value: "0",
    data: encodeFunctionData({ abi: BINARY_MARKET_ABI, functionName: "buy", args: [BigInt(id), yes, collateralIn, minShares] }),
    description: `Buy ${yes ? "YES" : "NO"} on market #${id} with ${Number(collateralIn) / 1e6} USDC (min ${Number(minShares) / 1e6} shares)`,
  };
}

/** Confirms a submitted buy: success status, right contract and a Bought event from the expected buyer. */
export async function verifyMarketBuy(client: PublicClient, hash: Hex, market: Address, buyer: Address) {
  const r = await client.getTransactionReceipt({ hash });
  const ok = r.status === "success" && r.to?.toLowerCase() === market.toLowerCase();
  const ev = parseEventLogs({ abi: BINARY_MARKET_ABI, eventName: "Bought", logs: r.logs })
    .find((l) => l.args.buyer.toLowerCase() === buyer.toLowerCase());
  return { ok: ok && !!ev, blockNumber: r.blockNumber, sharesOut: ev?.args.sharesOut ?? null, gasUsed: r.gasUsed };
}
