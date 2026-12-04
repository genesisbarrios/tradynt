import { createHash } from "node:crypto";
import { Client, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { HEDERA_TESTNET } from "@tradynt/shared";

// Hedera Consensus Service audit trail. Full payloads live in Supabase; HCS stores
// a small envelope with the sha256 of the canonical JSON so anyone can verify it later.

export type AuditType = "decision" | "risk_result" | "proposal" | "approval" | "submission" | "confirmation" | "failure" | "ens_update";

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

export type AuditVerification = {
  ok: boolean;
  detail: string;
  consensusTimestamp: string | null;
  url: string;
};

/**
 * Proves a stored record was published: the HCS message at (topic, sequence) must be a Tradynt
 * envelope whose hash equals the canonical hash of the payload we hold now, for the same ref.
 */
export async function verifyAuditRecord(
  r: { topicId: string; sequence: number; payload: unknown; ref: string; type: AuditType },
  read: (topicId: string, sequence: number) => Promise<MirrorTopicMessage | null> = readAuditMessage,
): Promise<AuditVerification> {
  const url = `${HEDERA_TESTNET.hashscan}/topic/${r.topicId}/message/${r.sequence}`;
  const m = await read(r.topicId, r.sequence);
  if (!m) return { ok: false, detail: "Message not found on the mirror node (yet).", consensusTimestamp: null, url };
  const e = m.envelope;
  if (!e || e.app !== "tradynt") return { ok: false, detail: "Message is not a Tradynt audit envelope.", consensusTimestamp: m.consensusTimestamp, url };
  if (e.ref !== r.ref || e.type !== r.type) return { ok: false, detail: `Envelope is for ${e.type} ${e.ref}, not ${r.type} ${r.ref}.`, consensusTimestamp: m.consensusTimestamp, url };
  const hash = hashPayload(r.payload);
  if (e.hash !== hash) return { ok: false, detail: `Hash on Hedera ${e.hash.slice(0, 12)}… differs from stored data ${hash.slice(0, 12)}…`, consensusTimestamp: m.consensusTimestamp, url };
  return { ok: true, detail: "Stored data matches the hash published on Hedera.", consensusTimestamp: m.consensusTimestamp, url };
}
