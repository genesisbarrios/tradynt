// Dry run of the Momentum Trader's BUY proposal path against the user's real testnet account.
// Builds the unsigned transaction only. Nothing is signed or submitted.
// The confidence value is a test input (Claude isn't configured yet); it only exercises the pipeline.
// Usage: pnpm exec tsx --env-file=.env scripts/spike-momentum-proposal.ts
import { Transaction } from "@hiero-ledger/sdk";
import { HEDERA_MAINNET_DATA } from "@tradynt/shared";
import { getMainnetCandles } from "@tradynt/market-data";
import { analyzeMomentum } from "@tradynt/strategy";
import { buildMomentumBuyProposal, MemoryStore, MOMENTUM_RISK_CONFIG } from "@tradynt/agents";

const user = process.env.HEDERA_USER_ACCOUNT_ID;
if (!user) throw new Error("HEDERA_USER_ACCOUNT_ID missing in .env");

const series = await getMainnetCandles(HEDERA_MAINNET_DATA.tokens.SAUCE.id, "HOUR", 6 * 86400);
const snapshot = analyzeMomentum(series.candles)!;
const store = new MemoryStore();
const now = () => Math.floor(Date.now() / 1000);

for (const confidence of [80, 60]) {
  const r = await buildMomentumBuyProposal({
    store, decisionId: `dry-run-${confidence}`, userAccountId: user, snapshot, confidence,
    signalFetchedAt: series.fetchedAt, liquidityUsd: series.liquidityUsd, cfg: MOMENTUM_RISK_CONFIG, slippageBps: 50, now,
  });
  console.log(`\n=== test confidence ${confidence} ===`);
  console.log("risk pass:", r.risk?.pass, "| failed:", r.risk?.checks.filter((c) => !c.pass).map((c) => `${c.name}: ${c.detail}`));
  console.log("notes:", r.notes);
  if (r.proposal) {
    const tx = Transaction.fromBytes(Buffer.from(r.proposal.txPayload, "base64"));
    console.log("proposal:", r.proposal.summary);
    console.log("decoded tx id:", tx.transactionId?.toString(), "| payloadHash:", r.proposal.payloadHash.slice(0, 16));
  }
}
