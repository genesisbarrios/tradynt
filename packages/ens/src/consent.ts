import { getAddress, isAddressEqual, recoverTypedDataAddress, type Address, type Hex, type LocalAccount } from "viem";

// Signed consent: the agent's wallet signs an EIP-712 AgentBinding to confirm it belongs to the
// ENS name. The signature is published in the agent.consent text record; the directory only
// shows the wallet as linked if the signature recovers to that wallet and it matches the addr record.

export const CONSENT_DOMAIN = (chainId: number) => ({ name: "Tradynt Agent Binding", version: "1", chainId }) as const;
export const CONSENT_TYPES = {
  AgentBinding: [
    { name: "ensName", type: "string" },
    { name: "wallet", type: "address" },
    { name: "chainId", type: "uint256" },
    { name: "issuedAt", type: "uint256" },
  ],
} as const;

export type Consent = { wallet: Address; chainId: number; issuedAt: number; signature: Hex };

export async function signConsent(account: LocalAccount, ensName: string, chainId: number, issuedAt: number): Promise<Consent> {
  const signature = await account.signTypedData({
    domain: CONSENT_DOMAIN(chainId), types: CONSENT_TYPES, primaryType: "AgentBinding",
    message: { ensName, wallet: account.address, chainId: BigInt(chainId), issuedAt: BigInt(issuedAt) },
  });
  return { wallet: account.address, chainId, issuedAt, signature };
}

export type ConsentCheck = { ok: boolean; detail: string; wallet: Address | null };

/** Verifies an agent.consent record for `ensName`, and that it matches the name's addr record. */
export async function verifyConsent(ensName: string, record: string | null, addr: Address | null, expectedChainId: number): Promise<ConsentCheck> {
  if (!record) return { ok: false, detail: "No consent record.", wallet: null };
  let c: Consent;
  try {
    c = JSON.parse(record) as Consent;
    c.wallet = getAddress(c.wallet);
  } catch {
    return { ok: false, detail: "Consent record is not valid JSON.", wallet: null };
  }
  if (c.chainId !== expectedChainId) return { ok: false, detail: `Signed for chain ${c.chainId}, expected ${expectedChainId}.`, wallet: c.wallet };
  let signer: Address;
  try {
    signer = await recoverTypedDataAddress({
      domain: CONSENT_DOMAIN(c.chainId), types: CONSENT_TYPES, primaryType: "AgentBinding",
      message: { ensName, wallet: c.wallet, chainId: BigInt(c.chainId), issuedAt: BigInt(c.issuedAt) }, signature: c.signature,
    });
  } catch {
    return { ok: false, detail: "Signature does not decode.", wallet: c.wallet };
  }
  if (!isAddressEqual(signer, c.wallet)) return { ok: false, detail: "Signature is not from the named wallet.", wallet: c.wallet };
  if (!addr || !isAddressEqual(addr, c.wallet)) return { ok: false, detail: "Signed wallet doesn't match the name's address record.", wallet: c.wallet };
  return { ok: true, detail: `Signed by ${c.wallet} at ${new Date(c.issuedAt * 1000).toISOString()}.`, wallet: c.wallet };
}
