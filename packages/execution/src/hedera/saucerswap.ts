import {
  AccountAllowanceApproveTransaction, AccountId, ContractExecuteTransaction, ContractId, Hbar, HbarUnit, TokenId, TransactionId, type Client,
} from "@hiero-ledger/sdk";
import { Interface, solidityPacked } from "ethers";
import { HEDERA_TESTNET } from "@tradynt/shared";

// SaucerSwap V2 on Hedera testnet. Builds UNSIGNED transactions only; the user's wallet signs.
// Function signatures from docs.saucerswap.finance (V2 swap + quote pages), checked 2026-12-04.

export const ROUTER_ABI = [
  "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
  "function multicall(bytes[] data) payable returns (bytes[] results)",
  "function refundETH() payable",
  "function unwrapWHBAR(uint256 amountMinimum, address recipient) payable",
];
const QUOTER_ABI = [
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
];
const router = new Interface(ROUTER_ABI);
const quoter = new Interface(QUOTER_ABI);

export const SAUCER_TESTNET = {
  router: HEDERA_TESTNET.saucerV2SwapRouter, // 0.0.1414040
  quoter: "0.0.1390002",
  whbarToken: HEDERA_TESTNET.tokens.WHBAR.id, // 0.0.15058
};

const tokenAddr = (id: string) => `0x${TokenId.fromString(id).toEvmAddress()}`;
const contractAddr = (id: string) => `0x${ContractId.fromString(id).toEvmAddress()}`;

/** V3-style path: token(20) fee(3) token(20) ... */
export function encodePath(tokens: string[], fees: number[]): string {
  if (tokens.length !== fees.length + 1) throw new Error("path needs one more token than fees");
  const types: string[] = [];
  const values: (string | number)[] = [];
  tokens.forEach((t, i) => {
    types.push("address");
    values.push(tokenAddr(t));
    if (i < fees.length) { types.push("uint24"); values.push(fees[i]!); }
  });
  return solidityPacked(types, values);
}

export type SwapQuote = {
  tokenIn: string; tokenOut: string; fee: number;
  amountIn: bigint; amountOut: bigint; gasEstimate: bigint;
  quotedAt: number; // unix seconds
};

/** Gas-free quote via the mirror node's contract call endpoint. */
export async function quoteExactInput(tokenIn: string, tokenOut: string, fee: number, amountIn: bigint): Promise<SwapQuote> {
  const data = quoter.encodeFunctionData("quoteExactInput", [encodePath([tokenIn, tokenOut], [fee]), amountIn]);
  const res = await fetch(`${HEDERA_TESTNET.mirrorNode}/api/v1/contracts/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ block: "latest", data, to: contractAddr(SAUCER_TESTNET.quoter), estimate: false }),
  });
  const body = (await res.json()) as { result?: string; _status?: unknown };
  if (!res.ok || !body.result) throw new Error(`Quote failed (${res.status}): ${JSON.stringify(body).slice(0, 300)}`);
  const [amountOut, , , gasEstimate] = quoter.decodeFunctionResult("quoteExactInput", body.result);
  return { tokenIn, tokenOut, fee, amountIn, amountOut: amountOut as bigint, gasEstimate: gasEstimate as bigint, quotedAt: Math.floor(Date.now() / 1000) };
}

/** amountOut reduced by slippage (basis points). */
export const minOut = (amountOut: bigint, slippageBps: number) => (amountOut * BigInt(10_000 - slippageBps)) / 10_000n;

export type UnsignedHederaTx = {
  bytes: Uint8Array;
  transactionId: string;
  summary: Record<string, string>;
};

/**
 * HBAR -> token swap: multicall(exactInput, refundETH) with HBAR attached.
 * The transaction is frozen with the USER as payer and returned unsigned.
 */
export function buildHbarToTokenSwap(p: {
  client: Client; // only used for node selection when freezing; its operator does NOT sign
  payerAccountId: string;
  recipientEvmAddress: string; // user's EVM address (ECDSA alias or long-zero)
  tokenOut: string;
  fee: number;
  amountInTinybar: bigint;
  amountOutMinimum: bigint;
  deadlineSec: number;
  gas?: number;
}): UnsignedHederaTx {
  const path = encodePath([SAUCER_TESTNET.whbarToken, p.tokenOut], [p.fee]);
  const swap = router.encodeFunctionData("exactInput", [{
    path, recipient: p.recipientEvmAddress, deadline: p.deadlineSec, amountIn: p.amountInTinybar, amountOutMinimum: p.amountOutMinimum,
  }]);
  const refund = router.encodeFunctionData("refundETH");
  const data = router.encodeFunctionData("multicall", [[swap, refund]]);

  const txId = TransactionId.generate(AccountId.fromString(p.payerAccountId));
  const tx = new ContractExecuteTransaction()
    .setContractId(SAUCER_TESTNET.router)
    .setGas(p.gas ?? 1_000_000)
    .setPayableAmount(Hbar.from(p.amountInTinybar.toString(), HbarUnit.Tinybar))
    .setFunctionParameters(Buffer.from(data.slice(2), "hex"))
    .setTransactionId(txId)
    .setTransactionMemo("Tradynt: momentum.tradynt.eth swap")
    .freezeWith(p.client);

  return {
    bytes: tx.toBytes(),
    transactionId: txId.toString(),
    summary: {
      venue: "SaucerSwap V2 (Hedera testnet)",
      router: SAUCER_TESTNET.router,
      payer: p.payerAccountId,
      pay: `${Number(p.amountInTinybar) / 1e8} HBAR`,
      receiveToken: p.tokenOut,
      minimumReceived: p.amountOutMinimum.toString(),
      fee: `${p.fee / 10_000}%`,
      deadline: new Date(p.deadlineSec * 1000).toISOString(),
    },
  };
}

/**
 * Token -> HBAR swap: multicall(exactInput to the router, unwrapWHBAR to the user).
 * Requires an HTS allowance for the router first (buildTokenAllowance).
 */
export function buildTokenToHbarSwap(p: {
  client: Client;
  payerAccountId: string;
  recipientEvmAddress: string;
  tokenIn: string;
  fee: number;
  amountIn: bigint; // token base units
  amountOutMinimumTinybar: bigint;
  deadlineSec: number;
  gas?: number;
}): UnsignedHederaTx {
  const path = encodePath([p.tokenIn, SAUCER_TESTNET.whbarToken], [p.fee]);
  const swap = router.encodeFunctionData("exactInput", [{
    path, recipient: contractAddr(SAUCER_TESTNET.router), deadline: p.deadlineSec, amountIn: p.amountIn, amountOutMinimum: p.amountOutMinimumTinybar,
  }]);
  const unwrap = router.encodeFunctionData("unwrapWHBAR", [p.amountOutMinimumTinybar, p.recipientEvmAddress]);
  const data = router.encodeFunctionData("multicall", [[swap, unwrap]]);
  const txId = TransactionId.generate(AccountId.fromString(p.payerAccountId));
  const tx = new ContractExecuteTransaction()
    .setContractId(SAUCER_TESTNET.router)
    .setGas(p.gas ?? 1_000_000)
    .setFunctionParameters(Buffer.from(data.slice(2), "hex"))
    .setTransactionId(txId)
    .setTransactionMemo("Tradynt: momentum.tradynt.eth swap")
    .freezeWith(p.client);
  return {
    bytes: tx.toBytes(),
    transactionId: txId.toString(),
    summary: {
      venue: "SaucerSwap V2 (Hedera testnet)", router: SAUCER_TESTNET.router, payer: p.payerAccountId,
      payToken: p.tokenIn, payAmount: p.amountIn.toString(), receive: "HBAR",
      minimumReceived: `${Number(p.amountOutMinimumTinybar) / 1e8} HBAR`, fee: `${p.fee / 10_000}%`,
      deadline: new Date(p.deadlineSec * 1000).toISOString(),
    },
  };
}

/** Exact-amount HTS allowance letting the router pull `amount` of `token` from the owner. */
export function buildTokenAllowance(p: { client: Client; ownerAccountId: string; token: string; amount: bigint }): UnsignedHederaTx {
  const txId = TransactionId.generate(AccountId.fromString(p.ownerAccountId));
  const tx = new AccountAllowanceApproveTransaction()
    .approveTokenAllowance(p.token, p.ownerAccountId, SAUCER_TESTNET.router, Number(p.amount))
    .setTransactionId(txId)
    .setTransactionMemo("Tradynt: allow SaucerSwap router")
    .freezeWith(p.client);
  return {
    bytes: tx.toBytes(),
    transactionId: txId.toString(),
    summary: { action: "token allowance", token: p.token, spender: SAUCER_TESTNET.router, amount: p.amount.toString() },
  };
}

export type HederaReceiptCheck = { ok: boolean; status: string; consensusTimestamp?: string; hashscan: string };

/** Verify the result from the mirror node (independent of what the wallet reported). */
export async function verifyHederaTx(transactionId: string): Promise<HederaReceiptCheck> {
  // Mirror node format: 0.0.x-seconds-nanos
  const [acct, ts] = transactionId.split("@");
  const mirrorId = `${acct}-${ts!.replace(".", "-")}`;
  const hashscan = `${HEDERA_TESTNET.hashscan}/transaction/${transactionId}`;
  const res = await fetch(`${HEDERA_TESTNET.mirrorNode}/api/v1/transactions/${mirrorId}`);
  if (!res.ok) return { ok: false, status: `not_found_${res.status}`, hashscan };
  const body = (await res.json()) as { transactions: { result: string; consensus_timestamp: string }[] };
  const t = body.transactions[0];
  return { ok: t?.result === "SUCCESS", status: t?.result ?? "unknown", consensusTimestamp: t?.consensus_timestamp, hashscan };
}
