import { createHash } from "node:crypto";
import { Client, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { HEDERA_TESTNET } from "@tradynt/shared";

// Hedera Consensus Service audit trail. Full payloads live in Supabase; HCS stores
// a small envelope with the sha256 of the canonical JSON so anyone can verify it later.

export type AuditType = "decision" | "risk_result" | "approval" | "submission" | "confirmation" | "failure" | "ens_update";

export type AuditEnvelope = {
  v: 1;
  app: "tradynt";
  type: AuditType;
  agent: string; // ENS name, e.g. momentum.tradynt.eth
  ref: string; // proposal / decision id
  hash: string; // sha256 of canonicalJson(payload)
  ts: number; // unix seconds
  chain?: string;
  tx?: string; // on-chain tx id/hash when relevant
};

/** JSON with sorted keys at every level, so the same data always hashes the same. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
      : typeof v === "bigint" ? v.toString() : v,
  );
}

export const sha256Hex = (s: string) => createHash("sha256").update(s).digest("hex");
export const hashPayload = (payload: unknown) => sha256Hex(canonicalJson(payload));

export function operatorClient(env: { HEDERA_OPERATOR_ID?: string; HEDERA_OPERATOR_KEY?: string }): Client {
  if (!env.HEDERA_OPERATOR_ID || !env.HEDERA_OPERATOR_KEY) throw new Error("HEDERA_OPERATOR_ID / HEDERA_OPERATOR_KEY missing");
  const key = PrivateKey.fromStringECDSA(env.HEDERA_OPERATOR_KEY.replace(/^0x/, ""));
  return Client.forTestnet().setOperator(env.HEDERA_OPERATOR_ID, key);
}

export async function createAuditTopic(client: Client, memo = "Tradynt agent audit log"): Promise<string> {
  const op = client.operatorPublicKey;
  const tx = new TopicCreateTransaction().setTopicMemo(memo);
  if (op) tx.setSubmitKey(op); // only the operator may publish
  const receipt = await (await tx.execute(client)).getReceipt(client);
  return receipt.topicId!.toString();
}

export async function publishAudit(
  client: Client,
  topicId: string,
  e: Omit<AuditEnvelope, "v" | "app" | "hash" | "ts"> & { payload: unknown },
): Promise<{ envelope: AuditEnvelope; sequence: number; txId: string }> {
  const { payload, ...rest } = e;
  const envelope: AuditEnvelope = { v: 1, app: "tradynt", ...rest, hash: hashPayload(payload), ts: Math.floor(Date.now() / 1000) };
  const resp = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(JSON.stringify(envelope)).execute(client);
  const receipt = await resp.getReceipt(client);
  return { envelope, sequence: Number(receipt.topicSequenceNumber), txId: resp.transactionId.toString() };
}

export type MirrorTopicMessage = { sequence: number; consensusTimestamp: string; envelope: AuditEnvelope | null; raw: string };

/** Read a message back from the mirror node (used by Decision Replay to prove the hash was published). */
export async function readAuditMessage(topicId: string, sequence: number): Promise<MirrorTopicMessage | null> {
  const res = await fetch(`${HEDERA_TESTNET.mirrorNode}/api/v1/topics/${topicId}/messages/${sequence}`);
  if (!res.ok) return null;
  const m = (await res.json()) as { sequence_number: number; consensus_timestamp: string; message: string };
  const raw = Buffer.from(m.message, "base64").toString("utf8");
  let envelope: AuditEnvelope | null = null;
  try { envelope = JSON.parse(raw); } catch { /* not ours */ }
  return { sequence: m.sequence_number, consensusTimestamp: m.consensus_timestamp, envelope, raw };
}

export const hashscanTopicUrl = (topicId: string) => `${HEDERA_TESTNET.hashscan}/topic/${topicId}`;
