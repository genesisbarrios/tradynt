// Dry run of the Momentum Trader's BUY and SELL proposal paths against a real testnet account.
// Builds unsigned transactions only. Nothing is signed or submitted.
// The confidence value is a test input (Claude isn't configured yet); it only exercises the pipeline.
// Usage: pnpm exec tsx --env-file=.env scripts/spike-momentum-proposal.ts
import { Transaction } from "@hiero-ledger/sdk";
import { HEDERA_MAINNET_DATA } from "@tradynt/shared";
import { getMainnetCandles } from "@tradynt/market-data";
import { analyzeMomentum } from "@tradynt/strategy";
import {
  buildMomentumBuyProposal, buildMomentumSellProposal, MemoryStore, MOMENTUM_RISK_CONFIG, type HederaStep,
} from "@tradynt/agents";

const user = process.env.HEDERA_USER_ACCOUNT_ID;
if (!user) throw new Error("HEDERA_USER_ACCOUNT_ID missing in .env");

const series = await getMainnetCandles(HEDERA_MAINNET_DATA.tokens.SAUCE.id, "HOUR", 6 * 86400);
const snapshot = analyzeMomentum(series.candles)!;
const now = () => Math.floor(Date.now() / 1000);

const cases = [
  { side: "BUY", confidence: 80, build: buildMomentumBuyProposal },
  { side: "BUY", confidence: 60, build: buildMomentumBuyProposal },
  { side: "SELL", confidence: 80, build: buildMomentumSellProposal },
] as const;

for (const c of cases) {
  const r = await c.build({
    store: new MemoryStore(), decisionId: `dry-run-${c.side}-${c.confidence}`, userAccountId: user, snapshot, confidence: c.confidence,
    signalFetchedAt: series.fetchedAt, liquidityUsd: series.liquidityUsd, cfg: MOMENTUM_RISK_CONFIG, slippageBps: 50, now,
  });
  console.log(`\n=== ${c.side} @ test confidence ${c.confidence} ===`);
  console.log("risk pass:", r.risk?.pass, "| failed:", r.risk?.checks.filter((x) => !x.pass).map((x) => `${x.name}: ${x.detail}`));
  console.log("notes:", r.notes);
  if (r.proposal) {
    console.log("proposal:", r.proposal.summary);
    for (const s of JSON.parse(r.proposal.txPayload) as HederaStep[]) {
      const tx = Transaction.fromBytes(Buffer.from(s.bytes, "base64"));
      console.log(` step: ${s.description} | ${tx.constructor.name} | tx id ${tx.transactionId?.toString()}`);
    }
    console.log("payloadHash:", r.proposal.payloadHash.slice(0, 16));
  }
}
