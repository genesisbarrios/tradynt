import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { parseUnits } from "viem";

const usdc = (n: number | string) => parseUnits(String(n), 6);
const E18 = 10n ** 18n;

async function setup(yesPriceE18 = 35n * 10n ** 16n) {
  const { viem, networkHelpers } = await network.create();
  const [owner, alice, bob] = await viem.getWalletClients();
  const token = await viem.deployContract("TestUSDC");
  const market = await viem.deployContract("BinaryMarket", [token.address, owner.account.address]);
  for (const w of [owner, alice, bob]) {
    await token.write.mint([w.account.address, usdc(10_000)]);
    await token.write.approve([market.address, usdc(10_000)], { account: w.account });
  }
  const closesAt = BigInt(await networkHelpers.time.latest()) + 86_400n;
  await market.write.createMarket(["Will the Fed cut rates in December?", "pm-123", closesAt, usdc(1_000), yesPriceE18]);
  return { viem, networkHelpers, owner, alice, bob, token, market, closesAt };
}

describe("BinaryMarket", () => {
  it("seeds the pool at the reference price", async () => {
    const { market } = await setup(35n * 10n ** 16n);
    const p = await market.read.yesPrice([0n]);
    assert.ok(p > 349n * 10n ** 15n && p < 351n * 10n ** 15n, `price ${p}`);
  });

  it("buying YES raises the YES price and credits shares", async () => {
    const { market, alice } = await setup();
    const before = await market.read.yesPrice([0n]);
    const [quote] = await market.read.quoteBuy([0n, true, usdc(100)]);
    await market.write.buy([0n, true, usdc(100), quote], { account: alice.account });
    assert.equal(await market.read.yesShares([0n, alice.account.address]), quote);
    assert.ok((await market.read.yesPrice([0n])) > before);
    // 100 USDC at ~35% should buy well over 100 shares
    assert.ok(quote > usdc(100));
  });

  it("enforces minShares (slippage)", async () => {
    const { viem, market, alice } = await setup();
    const [quote] = await market.read.quoteBuy([0n, false, usdc(50)]);
    await viem.assertions.revertWithCustomError(
      market.write.buy([0n, false, usdc(50), quote + 1n], { account: alice.account }), market, "Slippage");
  });

  it("rejects trades after close and before resolution redeem", async () => {
    const { viem, networkHelpers, market, alice, closesAt } = await setup();
    await viem.assertions.revertWithCustomError(market.write.redeem([0n], { account: alice.account }), market, "MarketNotResolved");
    await networkHelpers.time.increaseTo(closesAt);
    await viem.assertions.revertWithCustomError(market.write.buy([0n, true, usdc(10), 0n], { account: alice.account }), market, "MarketClosed");
  });

  it("only the owner resolves, winners redeem 1 USDC per share, and the contract stays solvent", async () => {
    const { viem, market, token, owner, alice, bob } = await setup();
    await market.write.buy([0n, true, usdc(200), 0n], { account: alice.account });
    await market.write.buy([0n, false, usdc(300), 0n], { account: bob.account });
    await viem.assertions.revertWithCustomError(market.write.resolve([0n, 1], { account: alice.account }), market, "OwnableUnauthorizedAccount");
    await market.write.resolve([0n, 1]); // YES

    const aliceShares = await market.read.yesShares([0n, alice.account.address]);
    const aliceBefore = await token.read.balanceOf([alice.account.address]);
    await market.write.redeem([0n], { account: alice.account });
    assert.equal((await token.read.balanceOf([alice.account.address])) - aliceBefore, aliceShares);

    const bobBefore = await token.read.balanceOf([bob.account.address]);
    await market.write.redeem([0n], { account: bob.account });
    assert.equal(await token.read.balanceOf([bob.account.address]), bobBefore); // NO lost

    await market.write.redeem([0n], { account: owner.account }); // owner's leftover YES from seeding
    await market.write.withdrawPool([0n]);
    // Everything owed was paid; only rounding dust may remain.
    const left = await token.read.balanceOf([market.address]);
    assert.ok(left <= 2n, `dust ${left}`);
  });

  it("rejects out-of-range prices", async () => {
    const { viem, market } = await setup();
    await viem.assertions.revertWithCustomError(
      market.write.createMarket(["q", "r", 9_999_999_999n, usdc(10), E18]), market, "BadPrice");
  });
});
