import { HEDERA_MAINNET_DATA, HEDERA_TESTNET } from "@tradynt/shared";

export type HederaBalances = { hbarTinybar: bigint; tokens: Record<string, bigint>; evmAddress: string | null; fetchedAt: number };

/** Balances for a testnet account from the mirror node (independent of any wallet). */
export async function getHederaBalances(accountId: string): Promise<HederaBalances> {
  const res = await fetch(`${HEDERA_TESTNET.mirrorNode}/api/v1/accounts/${accountId}?limit=100`);
  if (!res.ok) throw new Error(`Mirror node ${res.status} for ${accountId}`);
  const a = (await res.json()) as {
    evm_address?: string;
    balance: { balance: number; tokens: { token_id: string; balance: number }[] };
  };
  const tokens: Record<string, bigint> = {};
  for (const t of a.balance.tokens ?? []) tokens[t.token_id] = BigInt(t.balance);
  return { hbarTinybar: BigInt(a.balance.balance), tokens, evmAddress: a.evm_address ?? null, fetchedAt: Math.floor(Date.now() / 1000) };
}

/** Whether the account is associated with an HTS token (required before it can receive it). */
export async function isTokenAssociated(accountId: string, tokenId: string): Promise<boolean> {
  const res = await fetch(`${HEDERA_TESTNET.mirrorNode}/api/v1/accounts/${accountId}/tokens?token.id=${tokenId}`);
  if (!res.ok) return false;
  const j = (await res.json()) as { tokens: unknown[] };
  return j.tokens.length > 0;
}

/**
 * HBAR price in USD from SaucerSwap mainnet (WHBAR). Testnet tokens have no real value,
 * so portfolio sizing uses mainnet prices as the reference, the same way the signal does.
 */
export async function getHbarUsd(): Promise<number> {
  const res = await fetch(`${HEDERA_MAINNET_DATA.saucerApi}/tokens/${HEDERA_MAINNET_DATA.tokens.WHBAR.id}`);
  if (!res.ok) throw new Error(`SaucerSwap ${res.status}`);
  const j = (await res.json()) as { priceUsd: number };
  return j.priceUsd;
}

/** Current HTS allowance owner -> spender for a token (0 if none). */
export async function getTokenAllowance(ownerAccountId: string, tokenId: string, spenderId: string): Promise<bigint> {
  const res = await fetch(`${HEDERA_TESTNET.mirrorNode}/api/v1/accounts/${ownerAccountId}/allowances/tokens?spender.id=${spenderId}&token.id=${tokenId}`);
  if (!res.ok) throw new Error(`Mirror node ${res.status} for allowances of ${ownerAccountId}`);
  const j = (await res.json()) as { allowances: { amount: number }[] };
  return BigInt(j.allowances[0]?.amount ?? 0);
}
