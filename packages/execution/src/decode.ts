import { createHash } from "node:crypto";
import { AccountAllowanceApproveTransaction, ContractExecuteTransaction, Transaction } from "@hiero-ledger/sdk";
import { Interface } from "ethers";
import { decodeFunctionData, erc20Abi, type Hex } from "viem";
import { BINARY_MARKET_ABI } from "./evm/binaryMarket";
import { decodeUniswapSwap } from "./evm/uniswap";
import { ROUTER_ABI } from "./hedera/saucerswap";

// Decodes a proposal's stored unsigned payload into what will actually execute, so the approval
// screen shows the transaction itself rather than the agent's own summary of it.

export type DecodedCall = { fn: string; args: Record<string, string> };
export type DecodedStep = {
  description: string;
  kind: string; // ContractExecute | TokenAllowance | EvmCall | Unknown
  transactionId?: string;
  to?: string;
  payer?: string;
  value?: string;
  maxFee?: string;
  memo?: string;
  calls: DecodedCall[];
  error?: string;
};
export type DecodedProposal = { hashOk: boolean; steps: DecodedStep[] };

const router = new Interface(ROUTER_ABI);
const str = (v: unknown): string =>
  typeof v === "bigint" ? v.toString() : Array.isArray(v) ? `[${v.map(str).join(", ")}]` : typeof v === "object" && v ? JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)) : String(v);

/** V3 path bytes -> "0.0.a -(0.3%)-> 0.0.b". */
export function describePath(path: string): string {
  const hex = path.replace(/^0x/, "");
  const parts: string[] = [];
  for (let i = 0; i < hex.length; ) {
    const addr = hex.slice(i, i + 40);
    // HTS tokens use long-zero addresses: shard(4) realm(8) num(8) bytes.
    parts.push(/^0{24}/.test(addr) ? `0.0.${BigInt(`0x${addr.slice(24)}`)}` : `0x${addr}`);
    i += 40;
    if (i < hex.length) { parts.push(`-(${parseInt(hex.slice(i, i + 6), 16) / 10_000}%)->`); i += 6; }
  }
  return parts.join(" ");
}

function decodeRouterCall(data: string): DecodedCall[] {
  const tx = router.parseTransaction({ data });
  if (!tx) return [{ fn: "unknown", args: { data: data.slice(0, 10) } }];
  if (tx.name === "multicall") return (tx.args[0] as string[]).flatMap(decodeRouterCall);
  const args: Record<string, string> = {};
  tx.fragment.inputs.forEach((input, i) => {
    const v = tx.args[i];
    if (input.baseType === "tuple" && v && typeof v === "object") {
      input.components!.forEach((c, j) => {
        const x = (v as unknown as unknown[])[j];
        args[c.name] = c.name === "path" ? describePath(String(x)) : str(x);
      });
    } else {
      args[input.name] = str(v);
    }
  });
  return [{ fn: tx.name, args }];
}

function decodeHederaStep(s: { description: string; bytes: string }): DecodedStep {
  try {
    const tx = Transaction.fromBytes(Buffer.from(s.bytes, "base64"));
    const base = {
      description: s.description, transactionId: tx.transactionId?.toString(), payer: tx.transactionId?.accountId?.toString(),
      maxFee: tx.maxTransactionFee?.toString(), memo: tx.transactionMemo,
    };
    if (tx instanceof ContractExecuteTransaction) {
      const params = tx.functionParameters ? `0x${Buffer.from(tx.functionParameters).toString("hex")}` : "0x";
      return { ...base, kind: "ContractExecute", to: tx.contractId?.toString(), value: tx.payableAmount?.toString() ?? "0 ℏ", calls: decodeRouterCall(params) };
    }
    if (tx instanceof AccountAllowanceApproveTransaction) {
      return {
        ...base, kind: "TokenAllowance",
        calls: tx.tokenApprovals.map((a) => ({
          fn: "approveTokenAllowance",
          args: { token: String(a.tokenId), owner: String(a.ownerAccountId), spender: String(a.spenderAccountId), amount: String(a.amount) },
        })),
      };
    }
    return { ...base, kind: tx.constructor.name || "Unknown", calls: [], error: "Unexpected transaction type" };
  } catch (e) {
    return { description: s.description, kind: "Unknown", calls: [], error: `Could not decode: ${(e as Error).message}` };
  }
}

function decodeEvmStep(c: { description: string; to: string; data: Hex; value: string; chainId: number }): DecodedStep {
  const base = { description: c.description, kind: "EvmCall", to: c.to, value: `${c.value} wei`, memo: `chain ${c.chainId}` };
  try {
    const u = decodeUniswapSwap(c.to, c.data);
    if (u) return { ...base, kind: "UniswapSwap", calls: [{ fn: u.target === "proxy" ? "execute (Uniswap proxy → Universal Router)" : "execute (Universal Router)", args: u.args }] };
  } catch (e) {
    return { ...base, calls: [], error: `Uniswap swap calldata did not decode: ${(e as Error).message}` };
  }
  for (const abi of [BINARY_MARKET_ABI, erc20Abi] as const) {
    try {
      const d = decodeFunctionData({ abi, data: c.data });
      const item = abi.find((x) => x.type === "function" && x.name === d.functionName) as { inputs: readonly { name?: string }[] };
      const args: Record<string, string> = {};
      (d.args ?? []).forEach((v, i) => { args[item.inputs[i]?.name || `arg${i}`] = str(v); });
      return { ...base, calls: [{ fn: d.functionName, args }] };
    } catch { /* try next ABI */ }
  }
  return { ...base, calls: [], error: "Unknown function selector" };
}

export function decodeProposalPayload(p: { chain: string; txPayload: string; payloadHash: string }): DecodedProposal {
  const hashOk = createHash("sha256").update(p.txPayload).digest("hex") === p.payloadHash;
  let steps: DecodedStep[];
  try {
    const parsed = JSON.parse(p.txPayload) as unknown[];
    steps = p.chain === "hedera-testnet"
      ? (parsed as { description: string; bytes: string }[]).map(decodeHederaStep)
      : (parsed as Parameters<typeof decodeEvmStep>[0][]).map(decodeEvmStep);
  } catch (e) {
    steps = [{ description: "payload", kind: "Unknown", calls: [], error: `Unreadable payload: ${(e as Error).message}` }];
  }
  return { hashOk, steps };
}
