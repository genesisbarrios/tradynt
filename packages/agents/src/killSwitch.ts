import { isAddress, verifyMessage, type Hex } from "viem";
import { killSwitchMessage } from "@tradynt/shared";

export { killSwitchMessage };

// The emergency stop is changed only by the owner wallet: the browser signs a short message
// (EIP-191 personal_sign) and the server checks the signer and that the message is recent.

export const KILL_SWITCH_MAX_AGE_SEC = 300;

export type KillSwitchRequest = { active: boolean; reason: string; issuedAt: number; signature: Hex };

export function parseKillSwitchRequest(body: unknown): KillSwitchRequest | string {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.active !== "boolean") return "active must be true or false";
  if (typeof b.reason !== "string" || b.reason.length > 200) return "reason must be a string of at most 200 characters";
  if (typeof b.issuedAt !== "number" || !Number.isInteger(b.issuedAt)) return "issuedAt must be a unix timestamp";
  if (typeof b.signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(b.signature)) return "signature must be hex";
  return { active: b.active, reason: b.reason, issuedAt: b.issuedAt, signature: b.signature as Hex };
}

/** Returns null when the request is signed by the owner and fresh, otherwise the reason it isn't. */
export async function verifyKillSwitchRequest(req: KillSwitchRequest, owner: string | undefined, now: number): Promise<string | null> {
  if (!owner || !isAddress(owner)) return "SEPOLIA_USER_ADDRESS is not set, so no wallet is allowed to change the emergency stop";
  if (Math.abs(now - req.issuedAt) > KILL_SWITCH_MAX_AGE_SEC) return "Signature is too old; sign again";
  const ok = await verifyMessage({ address: owner, message: killSwitchMessage(req.active, req.reason, req.issuedAt), signature: req.signature }).catch(() => false);
  return ok ? null : "Not signed by the owner wallet";
}
