// Spike: live mainnet SaucerSwap candles -> indicators -> signal. Read-only, no keys.
import { HEDERA_MAINNET_DATA, HEDERA_TESTNET } from "@tradynt/shared";
import { findTestnetPool, getMainnetCandles, listActiveMarkets } from "@tradynt/market-data";
import { analyzeMomentum } from "@tradynt/strategy";

const series = await getMainnetCandles(HEDERA_MAINNET_DATA.tokens.SAUCE.id, "FIVEMIN", 2 * 86400);
console.log(`candles: ${series.candles.length}, liquidity $${series.liquidityUsd.toFixed(0)}, last candle ${new Date(series.lastCandleTs * 1000).toISOString()}`);
console.log(analyzeMomentum(series.candles));

const pool = await findTestnetPool(HEDERA_TESTNET.tokens.WHBAR.id, HEDERA_TESTNET.tokens.SAUCE.id, 3000);
console.log("testnet execution pool:", pool && { id: pool.id, fee: pool.fee, liquidity: pool.liquidity, tick: pool.tickCurrent });

const markets = await listActiveMarkets({ limit: 5 });
console.log("polymarket (read-only):", markets.map((m) => ({ q: m.question, yes: m.yesPrice, liq: Math.round(m.liquidity) })));
