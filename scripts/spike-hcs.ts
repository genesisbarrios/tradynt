// Spike: create the audit topic (once), publish a message, read it back from the mirror node.
// Usage: pnpm exec tsx --env-file=.env scripts/spike-hcs.ts
import { appendFileSync } from "node:fs";
import { createAuditTopic, hashPayload, hashscanTopicUrl, operatorClient, publishAudit, readAuditMessage } from "@tradynt/audit";

const client = operatorClient(process.env);
let topicId = process.env.HEDERA_AUDIT_TOPIC_ID;
if (!topicId) {
  topicId = await createAuditTopic(client);
  appendFileSync(".env", `HEDERA_AUDIT_TOPIC_ID=${topicId}\n`);
  console.log("created topic", topicId, "(saved to .env)");
}

const payload = { kind: "spike", note: "Tradynt audit trail online", at: new Date().toISOString() };
const { sequence, txId, envelope } = await publishAudit(client, topicId, { type: "decision", agent: "system", ref: "spike-hcs", payload });
console.log("published seq", sequence, "tx", txId);

// Mirror node lags consensus by a few seconds.
let back = null;
for (let i = 0; i < 10 && !back; i++) {
  await new Promise((r) => setTimeout(r, 3000));
  back = await readAuditMessage(topicId, sequence);
}
console.log("mirror:", back?.consensusTimestamp, "hash matches:", back?.envelope?.hash === hashPayload(payload) && back?.envelope?.hash === envelope.hash);
console.log(hashscanTopicUrl(topicId));
client.close();
