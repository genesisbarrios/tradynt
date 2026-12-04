# Tradynt

Multi-agent AI trading platform built for ETHGlobal Agentic Markets (Dec 2026).

- **Momentum Trader** (Hedera testnet): reads live SaucerSwap mainnet market data, computes EMA20/50, RSI14, ATR14 and volume ratio, and proposes swaps on SaucerSwap testnet.
- **News Trader** (Ethereum Sepolia): reads breaking news, compares its probability estimate with Polymarket's price, and proposes YES/NO positions on Tradynt's Sepolia prediction market.
- **ENSv2 identities**: every agent is a subname of `tradynt.eth` on Sepolia, with its own resolver, records and scoped permissions.
- **Uniswap**: swaps for collateral through the Uniswap API on Sepolia.

The AI never signs anything. A deterministic risk engine checks every trade, and every transaction is approved and signed in your own wallet.

> Work in progress. See [docs/PLAN.md](docs/PLAN.md) for the architecture and schedule.

## Development

Requires Node 22 and pnpm 10.

```bash
pnpm install          # then create .env with your keys (never committed)
pnpm test
pnpm exec tsx scripts/spike-momentum-live.ts   # live read-only market data check
```
