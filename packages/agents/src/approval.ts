import { formatEther, type Address, type Hex, type PublicClient } from "viem";
import type { Check } from "@tradynt/risk";
import { SEPOLIA } from "@tradynt/shared";
import {
  decodeProposalPayload, getHederaBalances, quoteExactInput, quoteMarketBuy, readMarket, usdcState, collateralOf,
  verifyHederaTx, verifyMarketBuy, verifyUniswapSwap, type DecodedProposal, type UniswapApi,
} from "@tradynt/execution";
import type { ProposalRecord, Store } from "./store";

// Approval gate. Runs right before the user signs: the proposal must be unchanged, unexpired,
// still executable at a fresh quote, and the emergency stop must be off. Recorded as the
// "approve" phase of the risk log. Then, after submission, the result is verified on-chain
// independently of what the wallet reported.

export type ApprovalResult = { ok: boolean; checks: Check[]; proposal: ProposalRecord | null; decoded: DecodedProposal | null };

const parsePath = (path: string) => {
  const m = path.match(/^(\S+) -\(([\d.]+)%\)-> (\S+)$/);
  return m ? { tokenIn: m[1]!, fee: Math.round(Number(m[2]) * 10_000), tokenOut: m[3]! } : null;
};

export async function approveProposal(
  store: Store,
  proposalId: string,
  wallet: string,
  deps: { evmClient?: PublicClient; uniswap?: UniswapApi | null; now?: () => number } = {},
): Promise<ApprovalResult> {
  const now = (deps.now ?? (() => Math.floor(Date.now() / 1000)))();
  const checks: Check[] = [];
  const add = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });

  const p = await store.getProposal(proposalId);
  if (!p) return { ok: false, checks: [{ name: "exists", pass: false, detail: "Proposal not found." }], proposal: null, decoded: null };

  add("status", p.status === "pending_approval", `Proposal is ${p.status.replace("_", " ")}.`);
  add("expiry", now < p.expiresAt, now < p.expiresAt ? `Expires in ${p.expiresAt - now}s.` : "Proposal expired.");
  const killed = await store.killSwitchActive();
  add("emergency_stop", !killed, killed ? "Emergency stop is active." : "Emergency stop is off.");

  const decoded = decodeProposalPayload(p);
  add("payload_hash", decoded.hashOk, decoded.hashOk ? "Transaction bytes match the proposed hash." : "Transaction bytes do not match the proposed hash.");
  const decodeErr = decoded.steps.find((s) => s.error);
  add("decodable", !decodeErr, decodeErr ? `Step could not be decoded: ${decodeErr.error}` : "Every step decodes.");

  try {
    if (p.chain === "hedera-testnet") await recheckHedera(p, decoded, wallet, add);
    else if (p.venue === "uniswap") await recheckUniswap(p, decoded, wallet, add, deps.evmClient, deps.uniswap, now);
    else await recheckSepolia(p, decoded, wallet, add, deps.evmClient);
  } catch (e) {
    add("fresh_quote", false, `Could not re-check the trade: ${(e as Error).message}`);
  }

  const ok = checks.every((c) => c.pass);
  await store.saveRisk({ decisionId: p.decisionId, phase: "approve", pass: ok, checks, config: { approval: true } as never, createdAt: now });
  if (ok) {
    await store.saveApproval({ proposalId: p.id, wallet, payloadHash: p.payloadHash, approvedAt: now });
    await store.setProposalStatus(p.id, "approved");
  } else if (p.status === "pending_approval" && checks.some((c) => !c.pass && ["expiry", "payload_hash", "fresh_quote", "market_open"].includes(c.name))) {
    // Can't become valid again; the agent proposes anew on its next tick.
    await store.setProposalStatus(p.id, now >= p.expiresAt ? "expired" : "invalidated");
  }
  return { ok, checks, proposal: await store.getProposal(p.id), decoded };
}

type Add = (name: string, pass: boolean, detail: string) => void;

async function recheckHedera(p: ProposalRecord, d: DecodedProposal, wallet: string, add: Add) {
  const payers = new Set(d.steps.map((s) => s.payer));
  add("wallet", payers.size === 1 && payers.has(wallet), `Transactions are paid by ${[...payers].join(", ")}; connected account ${wallet}.`);

  const swapStep = d.steps.find((s) => s.calls.some((c) => c.fn === "exactInput"));
  const swap = swapStep?.calls.find((c) => c.fn === "exactInput");
  const path = swap && parsePath(swap.args.path ?? "");
  if (!swap || !path) { add("fresh_quote", false, "No swap found in the proposal."); return; }
  const amountIn = BigInt(swap.args.amountIn!);
  const minOut = BigInt(swap.args.amountOutMinimum!);
  const q = await quoteExactInput(path.tokenIn, path.tokenOut, path.fee, amountIn);
  add("fresh_quote", q.amountOut >= minOut, `Fresh quote ${q.amountOut} vs minimum ${minOut} (${path.tokenIn} -> ${path.tokenOut}).`);

  const deadline = Number(swap.args.deadline);
  add("deadline", deadline > Math.floor(Date.now() / 1000) + 15, `Swap deadline ${new Date(deadline * 1000).toISOString()}.`);

  const bal = await getHederaBalances(wallet);
  const allowanceStep = d.steps.find((s) => s.kind === "TokenAllowance");
  if (allowanceStep) {
    const held = bal.tokens[path.tokenIn] ?? 0n;
    add("balance", held >= amountIn, `Holds ${held} of ${path.tokenIn}; needs ${amountIn}.`);
  } else {
    const needTinybar = amountIn + 200_000_000n; // + 2 HBAR for fees
    add("balance", bal.hbarTinybar >= needTinybar, `Holds ${Number(bal.hbarTinybar) / 1e8} HBAR; needs ${Number(needTinybar) / 1e8} incl. fees.`);
  }
}

async function recheckUniswap(p: ProposalRecord, d: DecodedProposal, wallet: string, add: Add, client: PublicClient | undefined, uniswap: UniswapApi | null | undefined, now: number) {
  if (!client) { add("fresh_quote", false, "No Sepolia client configured."); return; }
  if (!uniswap) { add("fresh_quote", false, "UNISWAP_API_KEY is not set, so the swap can't be re-quoted."); return; }
  add("wallet", !!p.summary.wallet && p.summary.wallet.toLowerCase() === wallet.toLowerCase(), `Proposed for ${p.summary.wallet ?? "unknown"}; connected ${wallet}.`);
  const swapStep = d.steps.find((s) => s.kind === "UniswapSwap");
  const q = p.quote as { amountIn: string; minOut: string; tokenIn: Address; tokenOut: Address };
  if (!swapStep || !q?.minOut) { add("fresh_quote", false, "No Uniswap swap found in the proposal."); return; }
  const deadline = Number(swapStep.calls[0]?.args.deadline);
  add("deadline", deadline > now + 30, `Swap deadline ${new Date(deadline * 1000).toISOString()}.`);
  const amountIn = BigInt(q.amountIn);
  const fresh = await uniswap.quote({ swapper: wallet as Address, tokenIn: q.tokenIn, tokenOut: q.tokenOut, amount: amountIn, slippagePct: 0.5 });
  const out = BigInt(fresh.quote.output?.amount ?? "0");
  add("fresh_quote", out >= BigInt(q.minOut), `Fresh Uniswap quote ${Number(out) / 1e6} USDC vs minimum ${Number(q.minOut) / 1e6}.`);
  const eth = await client.getBalance({ address: wallet as Address });
  const value = BigInt(swapStep.value?.replace(/ wei$/, "") ?? "0");
  add("balance", eth > value, `Holds ${formatEther(eth)} ETH; the swap sends ${formatEther(value)} plus gas.`);
}

async function recheckSepolia(p: ProposalRecord, d: DecodedProposal, wallet: string, add: Add, client?: PublicClient) {
  if (!client) { add("fresh_quote", false, "No Sepolia client configured."); return; }
  add("wallet", !!p.summary.wallet && p.summary.wallet.toLowerCase() === wallet.toLowerCase(), `Proposed for ${p.summary.wallet ?? "unknown"}; connected ${wallet}.`);
  const buyStep = d.steps.find((s) => s.calls[0]?.fn === "buy");
  const buy = buyStep?.calls[0];
  if (!buyStep?.to || !buy) { add("fresh_quote", false, "No buy found in the proposal."); return; }
  const market = buyStep.to as Address;
  const id = Number(buy.args.id);
  const collateralIn = BigInt(buy.args.collateralIn!);
  const minShares = BigInt(buy.args.minShares!);

  const m = await readMarket(client, market, id);
  const open = m.outcome === "Unresolved" && m.closesAt > Math.floor(Date.now() / 1000);
  add("market_open", open, open ? `Market #${id} is open.` : `Market #${id} is closed or resolved.`);
  const q = await quoteMarketBuy(client, market, id, buy.args.yes === "true", collateralIn);
  add("fresh_quote", q.sharesOut >= minShares, `Fresh quote ${q.sharesOut} shares vs minimum ${minShares}.`);
  const token = await collateralOf(client, market);
  const u = await usdcState(client, wallet as Address, market, token);
  add("balance", u.balance >= collateralIn, `Holds ${Number(u.balance) / 1e6} USDC; needs ${Number(collateralIn) / 1e6}.`);
}

export type SubmissionResult = { ok: boolean; status: "confirmed" | "failed" | "submitted"; detail: string; explorerUrl: string | null };

/**
 * Record what the wallet submitted and verify it on-chain. Hedera: the transaction ids must be exactly
 * the proposal's (so the user signed what was approved). Sepolia: the final tx must be a buy from the
 * approved wallet that emitted Bought.
 */
export async function recordSubmission(
  store: Store,
  proposalId: string,
  submitted: { transactionIds?: string[]; txHashes?: Hex[] },
  deps: { evmClient?: PublicClient; now?: () => number; retries?: number; retryDelayMs?: number } = {},
): Promise<SubmissionResult> {
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const p = await store.getProposal(proposalId);
  if (!p) return { ok: false, status: "failed", detail: "Proposal not found.", explorerUrl: null };
  if (p.status !== "approved" && p.status !== "submitted") {
    return { ok: false, status: "failed", detail: `Proposal is ${p.status}; only approved proposals can be submitted.`, explorerUrl: null };
  }
  const submittedAt = now();
  const retries = deps.retries ?? 10;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  if (p.chain === "hedera-testnet") {
    const expected = decodeProposalPayload(p).steps.map((s) => s.transactionId);
    const got = submitted.transactionIds ?? [];
    if (got.length === 0 || got.some((t) => !expected.includes(t))) {
      return { ok: false, status: "failed", detail: "Submitted transaction ids are not the approved ones.", explorerUrl: null };
    }
    const last = got[got.length - 1]!;
    await store.saveExecution({ proposalId, txId: got.join(","), status: "submitted", receipt: null, explorerUrl: null, submittedAt, confirmedAt: null });
    await store.setProposalStatus(proposalId, "submitted");
    for (let i = 0; i < retries; i++) {
      const checks = await Promise.all(got.map((t) => verifyHederaTx(t)));
      const pending = checks.some((c) => c.status.startsWith("not_found"));
      if (!pending) {
        const ok = checks.every((c) => c.ok);
        const explorerUrl = checks[checks.length - 1]!.hashscan;
        await store.saveExecution({ proposalId, txId: got.join(","), status: ok ? "confirmed" : "failed", receipt: checks, explorerUrl, submittedAt, confirmedAt: now() });
        await store.setProposalStatus(proposalId, ok ? "confirmed" : "failed");
        return { ok, status: ok ? "confirmed" : "failed", detail: checks.map((c) => c.status).join(", "), explorerUrl };
      }
      await wait(deps.retryDelayMs ?? 2000);
    }
    return { ok: false, status: "submitted", detail: `Not on the mirror node yet (${last}).`, explorerUrl: null };
  }

  // Sepolia
  const hashes = submitted.txHashes ?? [];
  const client = deps.evmClient;
  const d = decodeProposalPayload(p);
  if (p.venue === "uniswap") {
    const swapStep = d.steps.find((s) => s.kind === "UniswapSwap");
    const q = p.quote as { minOut: string; tokenOut: Address };
    if (!client || !swapStep?.to || hashes.length === 0 || !p.summary.wallet) {
      return { ok: false, status: "failed", detail: "Missing transaction hash, client or wallet.", explorerUrl: null };
    }
    const last = hashes[hashes.length - 1]!;
    const explorerUrl = `${SEPOLIA.explorer}/tx/${last}`;
    await store.saveExecution({ proposalId, txId: hashes.join(","), status: "submitted", receipt: null, explorerUrl, submittedAt, confirmedAt: null });
    await store.setProposalStatus(proposalId, "submitted");
    const v = await verifyUniswapSwap(client, last, { wallet: p.summary.wallet as Address, to: swapStep.to as Address, tokenOut: q.tokenOut, minOut: BigInt(q.minOut) });
    const receipt = { blockNumber: v.blockNumber.toString(), received: v.received.toString(), gasUsed: v.gasUsed.toString(), status: v.status };
    await store.saveExecution({ proposalId, txId: hashes.join(","), status: v.ok ? "confirmed" : "failed", receipt, explorerUrl, submittedAt, confirmedAt: now() });
    await store.setProposalStatus(proposalId, v.ok ? "confirmed" : "failed");
    return { ok: v.ok, status: v.ok ? "confirmed" : "failed", detail: v.ok ? `Received ${Number(v.received) / 1e6} USDC in block ${receipt.blockNumber}.` : "Receipt did not show at least the minimum USDC arriving.", explorerUrl };
  }
  const buyStep = d.steps.find((s) => s.calls[0]?.fn === "buy");
  if (!client || !buyStep?.to || hashes.length === 0 || !p.summary.wallet) {
    return { ok: false, status: "failed", detail: "Missing transaction hash, client or wallet.", explorerUrl: null };
  }
  const last = hashes[hashes.length - 1]!;
  const explorerUrl = `${SEPOLIA.explorer}/tx/${last}`;
  await store.saveExecution({ proposalId, txId: hashes.join(","), status: "submitted", receipt: null, explorerUrl, submittedAt, confirmedAt: null });
  await store.setProposalStatus(proposalId, "submitted");
  const v = await verifyMarketBuy(client, last, buyStep.to as Address, p.summary.wallet as Address);
  const receipt = { blockNumber: v.blockNumber.toString(), sharesOut: v.sharesOut?.toString() ?? null, gasUsed: v.gasUsed.toString() };
  await store.saveExecution({ proposalId, txId: hashes.join(","), status: v.ok ? "confirmed" : "failed", receipt, explorerUrl, submittedAt, confirmedAt: now() });
  await store.setProposalStatus(proposalId, v.ok ? "confirmed" : "failed");
  return { ok: v.ok, status: v.ok ? "confirmed" : "failed", detail: v.ok ? `Bought ${receipt.sharesOut} shares in block ${receipt.blockNumber}.` : "Receipt did not show the approved buy.", explorerUrl };
}
