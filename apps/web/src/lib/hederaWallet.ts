"use client";

// HashPack (and other Hedera wallets) over WalletConnect. The wallet signs and submits the exact
// frozen transaction bytes the server approved; nothing is rebuilt in the browser.
// Loaded lazily so the WalletConnect bundle only downloads when someone signs.

import type { DAppConnector } from "@hashgraph/hedera-wallet-connect";

const MIRROR = "https://testnet.mirrornode.hedera.com";
export type HederaStep = { description: string; transactionId: string; bytes: string };

let connector: Promise<DAppConnector> | null = null;

export const walletConnectConfigured = () => !!process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;

async function getConnector(): Promise<DAppConnector> {
  const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;
  if (!projectId) throw new Error("NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is not set");
  connector ??= (async () => {
    const [{ DAppConnector, HederaJsonRpcMethod, HederaSessionEvent, HederaChainId }, { LedgerId }] = await Promise.all([
      import("@hashgraph/hedera-wallet-connect"),
      import("@hiero-ledger/sdk"),
    ]);
    const c = new DAppConnector(
      { name: "Tradynt", description: "Human-approved trading agents", url: window.location.origin, icons: [`${window.location.origin}/favicon.ico`] },
      LedgerId.TESTNET,
      projectId,
      Object.values(HederaJsonRpcMethod),
      [HederaSessionEvent.ChainChanged, HederaSessionEvent.AccountsChanged],
      [HederaChainId.Testnet],
    );
    await c.init({ logger: "error" });
    return c;
  })();
  return connector;
}

/** Returns the connected testnet account id (0.0.x), opening the pairing modal if needed. */
export async function connectHedera(): Promise<string> {
  const c = await getConnector();
  if (c.signers.length === 0) await c.openModal();
  const signer = c.signers[0];
  if (!signer) throw new Error("No Hedera account connected");
  return signer.getAccountId().toString();
}

/** Polls the mirror node until the transaction reaches consensus. */
async function waitForConsensus(transactionId: string, timeoutMs = 60_000): Promise<string> {
  const [acct, ts] = transactionId.split("@");
  const id = `${acct}-${ts!.replace(".", "-")}`;
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const res = await fetch(`${MIRROR}/api/v1/transactions/${id}`);
    if (res.ok) {
      const j = (await res.json()) as { transactions: { result: string }[] };
      const r = j.transactions[0]?.result;
      if (r) return r;
    }
    await new Promise((x) => setTimeout(x, 2_000));
  }
  throw new Error(`Timed out waiting for ${transactionId}`);
}

/**
 * Signs and executes each approved step in order with the connected wallet, waiting for consensus
 * before the next (an allowance must land before the swap that uses it).
 */
export async function signAndExecuteSteps(accountId: string, steps: HederaStep[], onStep: (i: number, txId: string, result: string) => void): Promise<string[]> {
  const c = await getConnector();
  const ids: string[] = [];
  for (const [i, s] of steps.entries()) {
    const res = (await c.signAndExecuteTransaction({ signerAccountId: `hedera:testnet:${accountId}`, transactionList: s.bytes })) as unknown as
      { result?: { transactionId?: string }; transactionId?: string };
    const txId = res.result?.transactionId ?? res.transactionId ?? s.transactionId;
    if (txId !== s.transactionId) throw new Error(`Wallet executed ${txId}, expected ${s.transactionId}`);
    const result = await waitForConsensus(txId);
    onStep(i, txId, result);
    ids.push(txId);
    if (result !== "SUCCESS") break; // stop; the server records the failure
  }
  return ids;
}
