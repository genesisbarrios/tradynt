import { connection } from "next/server";
import { getTestnetPools } from "@tradynt/market-data";

// SaucerSwap V2 pools on Hedera testnet (where the Momentum Trader executes).
export async function GET() {
  await connection();
  const pools = await getTestnetPools();
  return Response.json({
    source: "SaucerSwap V2 testnet",
    fetchedAt: Math.floor(Date.now() / 1000),
    pools: pools
      .filter((p) => BigInt(p.liquidity) > 0n)
      .map((p) => ({ id: p.id, fee: p.fee, liquidity: p.liquidity, tokenA: p.tokenA, tokenB: p.tokenB })),
  });
}
