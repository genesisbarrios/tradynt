// Spike: how many SaucerSwap mainnet candles are empty (no trades) per interval?
import { HEDERA_MAINNET_DATA } from "@tradynt/shared";
import { getMainnetCandles } from "@tradynt/market-data";
import { analyzeMomentum } from "@tradynt/strategy";

for (const [iv, lookback] of [["FIVEMIN", 2 * 86400], ["HOUR", 6 * 86400]] as const) {
  const s = await getMainnetCandles(HEDERA_MAINNET_DATA.tokens.SAUCE.id, iv, lookback);
  const empty = s.candles.filter((c) => c.volume === 0).length;
  const flat = s.candles.filter((c) => c.high === c.low).length;
  console.log(`${iv}: ${s.candles.length} candles, ${empty} zero-volume, ${flat} flat (high=low)`);
  const a = analyzeMomentum(s.candles);
  if (a) console.log(`  regime=${a.regime} signal=${a.signal} rsi=${a.rsi14.toFixed(1)} atr%=${a.atrPct.toFixed(3)} volRatio=${a.volumeRatio?.toFixed(2)} spread=${a.emaSpreadPct.toFixed(3)}%`);
}
