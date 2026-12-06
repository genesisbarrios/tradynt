# Tradynt

Multi-agent AI trading platform built for ETHGlobal Agentic Markets (Dec 2026).

- **Momentum Trader** (Hedera testnet): reads live SaucerSwap mainnet market data, computes EMA20/50, RSI14, ATR14 and volume ratio, and proposes swaps on SaucerSwap testnet.
- **News Trader** (Ethereum Sepolia): reads breaking news, compares its probability estimate with Polymarket's price, and proposes YES/NO positions on Tradynt's Sepolia prediction market.
- **ENSv2 identities**: every agent is a subname of `tradynt.eth` on Sepolia, with its own resolver, records and scoped permissions.
- **Uniswap**: swaps for collateral through the Uniswap API on Sepolia.

The AI never signs anything. A deterministic risk engine checks every trade, and every transaction is approved and signed in your own wallet.

> Work in progress. See [docs/PLAN.md](docs/PLAN.md) for the architecture and schedule.

## Partner integrations: where the code is

### Hedera (testnet)
| What | File |
|---|---|
| SaucerSwap mainnet candles and pool data (read-only market data) | `packages/market-data/src/saucerswap.ts` |
| Momentum strategy: EMA20/50, RSI14, ATR14, volume ratio, regime | `packages/strategy/src/indicators.ts`, `packages/strategy/src/momentum.ts` |
| Unsigned SaucerSwap testnet swap (user is payer, nothing signed server-side) | `packages/execution/src/hedera/saucerswap.ts` |
| Account balances via the mirror node | `packages/execution/src/hedera/account.ts` |
| HashPack signing through Hedera WalletConnect | `apps/web/src/lib/hederaWallet.ts` |
| HCS audit trail: every decision, check, approval and submission hashed to a topic | `packages/audit/src/index.ts`, `packages/agents/src/audited.ts` |
| Momentum agent tick | `packages/agents/src/momentum.ts` |

### ENSv2 (Sepolia)
| What | File |
|---|---|
| ENSv2 ABIs and role bitmaps (registrar, VerifiableFactory, UserRegistry, PermissionedResolver, UniversalResolverV2) | `packages/ens/src/contracts.ts` |
| Agent identities and records (ENSIP-26 `agent-context`, `agent-endpoint[a2a]`/`[web]`, plus `agent.*` keys) | `packages/ens/src/agents.ts` |
| EIP-712 signed consent (`AgentBinding`), verified against the name's address record | `packages/ens/src/consent.ts` |
| Live resolution through the Universal Resolver, and simulated cross-agent writes | `packages/ens/src/read.ts` |
| Agent writes its own `agent.status` with a key-scoped role (rate-limited) | `packages/ens/src/status.ts`, `apps/worker/src/index.ts` |
| Registration: `tradynt.eth` (commit → register), subregistry, one resolver per agent, subnames, grant/revoke | `scripts/ens-setup.ts` |
| Directory and permissions UI | `apps/web/src/components/EnsDirectory.tsx`, `apps/web/src/app/agents/page.tsx`, `apps/web/src/app/ens/page.tsx` |
| A2A agent card per ENS name | `apps/web/src/app/api/agents/[name]/agent-card/route.ts` |

Each agent has its **own PermissionedResolver**: resolver roles apply to every name a resolver serves, so a shared resolver would let one agent's key write another agent's records. Agent keys get `grantSetterRoles(setText(name, "agent.status", …))`, which scopes the role to that one key.

### Uniswap (Sepolia)
| What | File |
|---|---|
| Trading API client (`/check_approval`, `/quote`, `/swap`), proxy-approval flow, calldata decoding and checks | `packages/execution/src/evm/uniswap.ts` |
| News Trader proposes an ETH→USDC collateral swap when USDC runs low | `packages/agents/src/collateral.ts`, `packages/agents/src/news.ts` |
| Re-quote at approval, and receipt verification after the user submits | `packages/agents/src/approval.ts` |
| Decoded transaction shown before signing | `packages/execution/src/decode.ts`, `apps/web/src/app/approvals/page.tsx` |

Developer feedback: [FEEDBACK.md](FEEDBACK.md).

## Development

Requires Node 22 and pnpm 10.

```bash
pnpm install          # then create .env with your keys (never committed)
pnpm test
pnpm exec tsx scripts/spike-momentum-live.ts   # live read-only market data check
pnpm spike scripts/ens-setup.ts                # register tradynt.eth + agent subnames (needs SEPOLIA_DEPLOYER_KEY, TRADYNT_PUBLIC_URL)
pnpm spike scripts/ens-setup.ts status         # what resolves right now
```
