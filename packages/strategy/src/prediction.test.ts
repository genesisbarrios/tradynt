import { describe, expect, it } from "vitest";
import { decidePrediction, evaluateEdge, kellyStakeUsd, poolYesPrice, quoteBuy, type Pool } from "./prediction";

const usdc = (n: number) => BigInt(Math.round(n * 1e6));
// Pool seeded like BinaryMarket.createMarket(liquidity=1000, yesPrice=0.35): no=1000, yes=1000*0.65/0.35
const pool35: Pool = { noReserve: usdc(1000), yesReserve: (usdc(1000) * 65n) / 35n };

describe("prediction math", () => {
  it("pool price matches the seeded probability", () => {
    expect(poolYesPrice(pool35)).toBeCloseTo(0.35, 4);
  });

  it("quoteBuy keeps the product invariant (never below k)", () => {
    const { sharesOut, fee } = quoteBuy(pool35, true, usdc(100));
    const inv = usdc(100) - fee;
    const y = pool35.yesReserve + inv - sharesOut;
    const n = pool35.noReserve + inv;
    expect(y * n >= pool35.yesReserve * pool35.noReserve).toBe(true);
    expect(fee).toBe(usdc(1)); // 1%
  });

  it("buys YES when the estimate is above the pool price, with fee and impact in the fill", () => {
    const e = evaluateEdge({ estimatedYes: 0.48, referenceYes: 0.35, pool: pool35, collateralIn: usdc(50) });
    expect(e.side).toBe("YES");
    expect(e.avgFillPrice).toBeGreaterThan(0.35); // fee + impact
    expect(e.edge).toBeCloseTo(0.48 - e.avgFillPrice, 10);
    expect(e.referenceGap).toBeCloseTo(0.13, 10);
  });

  it("buys NO when the estimate is below the pool price", () => {
    expect(evaluateEdge({ estimatedYes: 0.2, referenceYes: 0.35, pool: pool35, collateralIn: usdc(50) }).side).toBe("NO");
  });

  it("fractional Kelly is zero without edge and capped by the risk limit", () => {
    expect(kellyStakeUsd(0.3, 0.35, 1000, 50, 0.25)).toBe(0);
    expect(kellyStakeUsd(0.6, 0.35, 1000, 50, 0.25)).toBe(50); // uncapped would be ~96
    expect(kellyStakeUsd(0.4, 0.35, 1000, 50, 0.25)).toBeCloseTo(((0.05 / 0.65) * 0.25) * 1000, 6);
  });

  it("the Fed example: 35% market, 48% estimate -> BUY_YES within the stake cap", () => {
    const d = decidePrediction({ estimatedYes: 0.48, referenceYes: 0.35, pool: pool35, bankrollUsd: 1000, maxStakeUsd: 50 });
    expect(d.action).toBe("BUY_YES");
    expect(d.stakeUsd).toBeLessThanOrEqual(50);
    expect(d.edge!.expectedValueUsd).toBeGreaterThan(0);
  });

  it("holds when the edge is too small after fees", () => {
    const d = decidePrediction({ estimatedYes: 0.38, referenceYes: 0.35, pool: pool35, bankrollUsd: 1000, maxStakeUsd: 50 });
    expect(d.action).toBe("HOLD");
  });
});
