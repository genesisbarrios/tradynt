// News Trader math. Mirrors BinaryMarket.sol exactly (bigint, same rounding) so the agent's
// numbers match what the contract will actually do.

export const FEE_BPS = 100n; // must match BinaryMarket.FEE_BPS

const ceilDiv = (a: bigint, b: bigint) => (a === 0n ? 0n : (a - 1n) / b + 1n);

export type Pool = { yesReserve: bigint; noReserve: bigint };

/** Same as BinaryMarket.quoteBuy. */
export function quoteBuy(pool: Pool, yes: boolean, collateralIn: bigint): { sharesOut: bigint; fee: bigint } {
  const fee = (collateralIn * FEE_BPS) / 10_000n;
  const inv = collateralIn - fee;
  const y = pool.yesReserve + inv;
  const n = pool.noReserve + inv;
  const k = pool.yesReserve * pool.noReserve;
  const sharesOut = yes ? y - ceilDiv(k, n) : n - ceilDiv(k, y);
  return { sharesOut, fee };
}

/** P(YES) implied by the pool = no / (yes + no). */
export const poolYesPrice = (p: Pool) => Number(p.noReserve) / Number(p.yesReserve + p.noReserve);

export type EdgeInput = {
  estimatedYes: number; // agent's probability, 0..1
  referenceYes: number; // Polymarket price, 0..1 (shown for context)
  pool: Pool; // Tradynt Sepolia market reserves (where we'd trade)
  collateralIn: bigint; // proposed stake (USDC base units)
  gasCostUsd?: number; // execution cost estimate
  decimals?: number; // collateral decimals (USDC = 6)
};

export type EdgeResult = {
  side: "YES" | "NO";
  marketPrice: number; // pool price of the side we'd buy, before the trade
  avgFillPrice: number; // collateral paid per share, incl. fee and price impact
  estimatedProb: number; // our probability for that side
  edge: number; // estimatedProb - avgFillPrice
  sharesOut: bigint;
  expectedValueUsd: number; // shares * p - stake - gas
  maxPayoutUsd: number;
  priceImpactPct: number; // fill price vs pre-trade price
  referenceGap: number; // estimatedYes - referenceYes (vs Polymarket)
};

/** Picks the side where our estimate beats the pool, and prices the exact fill. */
export function evaluateEdge(i: EdgeInput): EdgeResult {
  const dec = 10 ** (i.decimals ?? 6);
  const yesPx = poolYesPrice(i.pool);
  const buyYes = i.estimatedYes >= yesPx;
  const side = buyYes ? "YES" : "NO";
  const p = buyYes ? i.estimatedYes : 1 - i.estimatedYes;
  const marketPrice = buyYes ? yesPx : 1 - yesPx;
  const { sharesOut } = quoteBuy(i.pool, buyYes, i.collateralIn);
  const stake = Number(i.collateralIn) / dec;
  const shares = Number(sharesOut) / dec;
  const avgFillPrice = shares > 0 ? stake / shares : 1;
  return {
    side,
    marketPrice,
    avgFillPrice,
    estimatedProb: p,
    edge: p - avgFillPrice,
    sharesOut,
    expectedValueUsd: shares * p - stake - (i.gasCostUsd ?? 0),
    maxPayoutUsd: shares,
    priceImpactPct: marketPrice > 0 ? ((avgFillPrice - marketPrice) / marketPrice) * 100 : 0,
    referenceGap: i.estimatedYes - i.referenceYes,
  };
}

export type PredictionPolicy = {
  minEdge: number; // e.g. 0.05 = 5 points after fees/impact
  minExpectedValueUsd: number;
  kellyFraction: number; // fraction of full Kelly to use (0.25 = quarter Kelly)
};

export const DEFAULT_PREDICTION_POLICY: PredictionPolicy = { minEdge: 0.05, minExpectedValueUsd: 0.5, kellyFraction: 0.25 };

/**
 * Fractional-Kelly stake for a binary bet at price `price` with win probability `p`.
 * Full Kelly f* = (p - price) / (1 - price). Capped by maxStakeUsd (the risk engine's allocation limit).
 */
export function kellyStakeUsd(p: number, price: number, bankrollUsd: number, maxStakeUsd: number, fraction: number): number {
  if (price <= 0 || price >= 1 || p <= price) return 0;
  const f = ((p - price) / (1 - price)) * fraction;
  return Math.max(0, Math.min(f * bankrollUsd, maxStakeUsd));
}

export type PredictionDecision = { action: "BUY_YES" | "BUY_NO" | "HOLD"; reasons: string[]; edge: EdgeResult | null; stakeUsd: number };

/** Deterministic decision from the agent's probability. The LLM supplies `estimatedYes`; this decides. */
export function decidePrediction(args: {
  estimatedYes: number;
  referenceYes: number;
  pool: Pool;
  bankrollUsd: number;
  maxStakeUsd: number;
  policy?: PredictionPolicy;
  gasCostUsd?: number;
}): PredictionDecision {
  const policy = args.policy ?? DEFAULT_PREDICTION_POLICY;
  const reasons: string[] = [];
  const yesPx = poolYesPrice(args.pool);
  const buyYes = args.estimatedYes >= yesPx;
  const p = buyYes ? args.estimatedYes : 1 - args.estimatedYes;
  const price = buyYes ? yesPx : 1 - yesPx;
  const stakeUsd = kellyStakeUsd(p, price, args.bankrollUsd, args.maxStakeUsd, policy.kellyFraction);
  if (stakeUsd < 1) {
    reasons.push(`Estimate ${(args.estimatedYes * 100).toFixed(1)}% vs market ${(yesPx * 100).toFixed(1)}% leaves no meaningful edge.`);
    return { action: "HOLD", reasons, edge: null, stakeUsd: 0 };
  }
  const collateralIn = BigInt(Math.floor(stakeUsd * 1e6));
  const edge = evaluateEdge({ estimatedYes: args.estimatedYes, referenceYes: args.referenceYes, pool: args.pool, collateralIn, gasCostUsd: args.gasCostUsd });
  reasons.push(`Buying ${edge.side} at an average ${(edge.avgFillPrice * 100).toFixed(1)}¢ per share against an estimated ${(edge.estimatedProb * 100).toFixed(1)}% chance.`);
  if (edge.edge < policy.minEdge) {
    reasons.push(`Edge after fees and price impact is ${(edge.edge * 100).toFixed(1)} points, below the ${policy.minEdge * 100}-point minimum.`);
    return { action: "HOLD", reasons, edge, stakeUsd: 0 };
  }
  if (edge.expectedValueUsd < policy.minExpectedValueUsd) {
    reasons.push(`Expected value $${edge.expectedValueUsd.toFixed(2)} is below the $${policy.minExpectedValueUsd} minimum.`);
    return { action: "HOLD", reasons, edge, stakeUsd: 0 };
  }
  reasons.push(`Edge ${(edge.edge * 100).toFixed(1)} points, expected value $${edge.expectedValueUsd.toFixed(2)} on a $${stakeUsd.toFixed(2)} stake.`);
  return { action: buyYes ? "BUY_YES" : "BUY_NO", reasons, edge, stakeUsd };
}
