import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { parseUnits, type Address, type Hex, type PublicClient } from "viem";
import { estimateAndPropose, MemoryStore, NEWS_RISK_CONFIG } from "@tradynt/agents";
import { listMarkets, verifyMarketBuy, type UnsignedEvmCall } from "@tradynt/execution";
import type { Analyst, EventAnalysis } from "@tradynt/llm";

// End-to-end News Trader step against real contracts on an in-process chain.
// Only the LLM is scripted (a stub Analyst); quotes, balances and the trade itself are on-chain.

const usdc = (n: number) => parseUnits(String(n), 6);

const stubAnalyst = (yes: number, confidence: number): Analyst => ({
  model: "stub",
  analyze: async () => ({
    ok: true, model: "stub", usage: { input: 0, output: 0 },
    value: {
      event_summary: "test", entities: [], claims: [], conflicting_reports: [], freshness: "fresh",
      estimated_yes_probability: yes, confidence, rationale: "test", risk_factors: [], would_change_estimate: "test",
    } satisfies EventAnalysis,
  }) as never,
});

async function setup(userUsdc: number) {
  const { viem, networkHelpers } = await network.create();
  const [owner, user] = await viem.getWalletClients();
  const client = (await viem.getPublicClient()) as unknown as PublicClient;
  const token = await viem.deployContract("TestUSDC");
  const market = await viem.deployContract("BinaryMarket", [token.address, owner.account.address]);
  await token.write.mint([owner.account.address, usdc(10_000)]);
  await token.write.approve([market.address, usdc(10_000)]);
  await token.write.mint([user.account.address, usdc(userUsdc)]);
  const closesAt = BigInt(await networkHelpers.time.latest()) + 86_400n;
  await market.write.createMarket(["Will the Fed cut rates in December?", "pm-123", closesAt, usdc(1_000), 35n * 10n ** 16n]);
  const [m] = await listMarkets(client, market.address);
  const now = () => Math.floor(Date.now() / 1000);
  const headline = {
    url: "https://example.test/a", source: "Federal Reserve", sourceId: "fed", tier: 1 as const,
    title: "Fed signals cut", summary: "", publishedAt: now() - 600,
  };
  return { client, user, market, token, m: m!, now, headline };
}

const run = (s: Awaited<ReturnType<typeof setup>>, analyst: Analyst, store = new MemoryStore()) =>
  estimateAndPropose({
    store, analyst, client: s.client, marketAddress: s.market.address, userAddress: s.user.account.address as Address,
    cfg: { ...NEWS_RISK_CONFIG, allowlist: { sepolia: [`${s.market.address}:0`] } }, now: s.now,
    headline: s.headline, market: s.m, openMarkets: [s.m], referenceYes: 0.35,
  });

describe("News Trader (estimateAndPropose)", () => {
  it("holds when the estimate matches the market", async () => {
    const s = await setup(100);
    const r = await run(s, stubAnalyst(0.36, 90));
    assert.equal(r.action, "HOLD");
    assert.equal(r.proposal, null);
  });

  it("proposes approve + buy that execute on-chain when the user signs them", async () => {
    const s = await setup(100);
    const r = await run(s, stubAnalyst(0.6, 85));
    assert.equal(r.action, "BUY_YES");
    assert.ok(r.risk?.pass, JSON.stringify(r.risk?.checks.filter((c) => !c.pass)));
    const calls = JSON.parse(r.proposal!.txPayload) as UnsignedEvmCall[];
    assert.equal(calls.length, 2); // approve (exact amount) then buy

    // The user's wallet signs and sends exactly the proposed calls.
    let hash: Hex = "0x";
    for (const c of calls) {
      hash = await s.user.sendTransaction({ to: c.to, data: c.data, value: 0n });
      await s.client.waitForTransactionReceipt({ hash });
    }
    const v = await verifyMarketBuy(s.client, hash, s.market.address, s.user.account.address as Address);
    assert.ok(v.ok);
    assert.ok(v.sharesOut! >= BigInt(Math.floor(Number(r.proposal!.summary.minShares) * 1e6)));
    assert.equal(await s.token.read.allowance([s.user.account.address, s.market.address]), 0n); // no leftover approval
  });

  it("risk engine blocks low confidence even with a large edge", async () => {
    const s = await setup(100);
    const r = await run(s, stubAnalyst(0.6, 50));
    assert.equal(r.action, "BUY_YES");
    assert.equal(r.risk?.pass, false);
    assert.ok(r.risk!.checks.some((c) => c.name === "confidence" && !c.pass));
    assert.equal(r.proposal, null);
  });

  it("risk engine blocks a stake that moves a small pool too much", async () => {
    const s = await setup(20_000); // 5% of 20k = $1000 into a $1000 pool
    // At 60% the strategy itself holds (impact eats the edge); at 90% the edge survives and risk must stop it.
    assert.equal((await run(s, stubAnalyst(0.6, 90))).action, "HOLD");
    const r = await run(s, stubAnalyst(0.9, 90));
    assert.equal(r.action, "BUY_YES");
    assert.equal(r.risk?.pass, false);
    assert.ok(r.risk!.checks.some((c) => !c.pass && /impact/i.test(c.name)), JSON.stringify(r.risk!.checks.filter((c) => !c.pass)));
  });
});
