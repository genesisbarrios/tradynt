"use client";

// Browser-wallet (MetaMask, Rabby, any EIP-1193 injected wallet) signing for Sepolia proposals.
// The wallet signs and sends; this code only passes along the exact calls the server approved.

type Eip1193 = { request(args: { method: string; params?: unknown[] }): Promise<unknown> };
export type EvmCall = { chainId: number; to: string; data: string; value: string; description: string };

const SEPOLIA_HEX = "0xaa36a7";

export function injectedWallet(): Eip1193 | null {
  return (globalThis as unknown as { ethereum?: Eip1193 }).ethereum ?? null;
}

export async function connectSepolia(w: Eip1193): Promise<string> {
  const [account] = (await w.request({ method: "eth_requestAccounts" })) as string[];
  if (!account) throw new Error("No account selected in the wallet");
  const chain = (await w.request({ method: "eth_chainId" })) as string;
  if (chain.toLowerCase() !== SEPOLIA_HEX) {
    await w.request({ method: "wallet_switchEthereumChain", params: [{ chainId: SEPOLIA_HEX }] });
  }
  return account;
}

async function waitForReceipt(w: Eip1193, hash: string, timeoutMs = 180_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const r = (await w.request({ method: "eth_getTransactionReceipt", params: [hash] })) as { status: string } | null;
    if (r) {
      if (r.status !== "0x1") throw new Error(`Transaction ${hash} reverted`);
      return;
    }
    await new Promise((res) => setTimeout(res, 2_000));
  }
  throw new Error(`Timed out waiting for ${hash}`);
}

/** Sends each call in order, waiting for each to confirm before the next (approve must land before buy). */
export async function sendCalls(w: Eip1193, from: string, calls: EvmCall[], onStep: (i: number, hash: string) => void): Promise<string[]> {
  const hashes: string[] = [];
  for (const [i, c] of calls.entries()) {
    if (c.chainId !== 11155111) throw new Error(`Unexpected chain ${c.chainId}`);
    const hash = (await w.request({ method: "eth_sendTransaction", params: [{ from, to: c.to, data: c.data, value: `0x${BigInt(c.value || "0").toString(16)}` }] })) as string;
    onStep(i, hash);
    await waitForReceipt(w, hash);
    hashes.push(hash);
  }
  return hashes;
}
