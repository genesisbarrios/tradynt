# Tradynt — Architecture & Implementation Plan

Multi-agent AI DeFi platform for ETHGlobal **Agentic Markets** (online, Dec 3–10, 2026).
Targets: Hedera "Smartest DeFi Agent", ENS "Best Integration of AI Agents with ENSv2", Uniswap "Build with Uniswap".

Status: **plan only, nothing built yet.** Items marked **[verify]** were not confirmed against a live source and are checked in the Day 1 spikes.

---

## 0. What the research found (Dec 4, 2026)

| Area | Finding | Impact |
|---|---|---|
| Hackathon | Runs Dec 3–10. Partner pool per participant READMEs: Hedera $15k (Smartest DeFi Agent $7k: $4k/$2k/$1k), ENS $5k, Uniswap $5k. Official prizes page blocked our fetch (403). | ~6 days of build time. Exact judging text **[verify]** in the ETHGlobal dashboard. |
| Hedera Agent Kit | v4 (May 2026) is split into `@hashgraph/hedera-agent-kit` + `/plugins`. `AgentMode.RETURN_BYTES` returns unsigned tx bytes (`raw.bytes`, Uint8Array) for the user to sign. `@hiero-ledger/sdk` succeeds `@hashgraph/sdk`. | Exactly the human-approval model we need. |
| SaucerSwap | Testnet REST: `https://test-api.saucerswap.finance` (current docs: no API key needed). Testnet V2 SwapRouter `0.0.1414040`, V1 RouterV3 `0.0.19264`, WHBAR `0.0.15058` (docs page is old **[verify]**). Official `hedera-dev/hak-saucerswap-plugin` exists for the Agent Kit. | Testnet pools exist but testnet volume is tiny, so candles/volume there are not meaningful market data. See decision D1. |
| ENSv2 | Live on Sepolia. viem ≥ 2.35 (read), ENSjs ≥ 5.2.5 (writes). `.eth` names via ETHRegistrar (commit-reveal, paid in test USDC/DAI). Subnames = `register()` on the parent's subregistry (UserRegistry via VerifiableFactory). Roles via `grantRoles/revokeRoles(resource, bitmap, account)` and `grantRootRoles`. | Real registrations and EAC are doable. |
| ENSv2 resolver permissions | **PermissionedResolver roles are not per-name**: a holder of `ROLE_SET_TEXT` can write that key on *every* name the resolver serves. Key-scoped grants use `grantSetterRoles(setTextCalldata, account)`. | Each agent subname gets **its own PermissionedResolver** so the News agent can't touch the Momentum agent's records. |
| Uniswap | "Uniswap API" (Trading API) supports Ethereum Sepolia (11155111), Base Sepolia, Unichain Sepolia. Universal Router 2.1.2 on Sepolia `0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3`. Router 2.0/2.1.1 support ends Oct 21, 2026. | Use Sepolia. Testnet liquidity for routes **[verify]** on Day 1. |
| Polymarket | Execution is Polygon mainnet. A NEX sandbox exists on Amoy (`nex.preprod.defi.euw2.polymarket.sh`) via `@polymarket/client`; access/stability unclear. Gamma API (market discovery, prices) is public and read-only. | Read real markets from Gamma; execute on our own Sepolia binary market. See decision D2. |
| News | GDELT DOC API is keyless and near-real-time (~15 min). Free tiers of NewsAPI/GNews/NewsData are delayed 12–24h or dev-only. | GDELT + curated RSS (Fed, SEC, BLS, major wires) as primary. |

---

## 1. Architecture

```
                ┌─────────────────────────── apps/web (Next.js, Vercel) ───────────────────────────┐
                │ Overview · Momentum · News · Agents (ENS) · Approvals · Risk · Activity · Replay │
                │ HashPack (Hedera WalletConnect)          MetaMask/Rabby (wagmi + viem, Sepolia)  │
                └──────────────┬──────────────────────────────────────────┬────────────────────────┘
                               │ Next API routes (read models, approval)  │ wallet signs exact bytes
                ┌──────────────▼─────────────── Supabase (Postgres) ──────▼────────────────────────┐
                │ market data · decisions · proposals · approvals · executions · positions · audit │
                └──────────────▲───────────────────────────────────────────────────────────────────┘
                               │
     ┌──────────────── apps/worker (Node 22, Railway) ────────────────────────────────────────────┐
     │ schedulers → market-data → strategy (quant) → LLM analysis (Zod) → RISK ENGINE → proposal   │
     │                                     ↓ unsigned tx bytes / calldata only                     │
     │ execution adapters: hedera(saucerswap) · uniswap(sepolia) · prediction(sepolia contract)    │
     │ audit: HCS topic publisher · ENS agent-status updater (scoped keys)                         │
     └─────────────────────────────────────────────────────────────────────────────────────────────┘
```

Chain split (nothing is faked onto the wrong chain):

| Network | Used for |
|---|---|
| Hedera testnet | Momentum Trader swaps on SaucerSwap, HTS tokens, HCS audit topic |
| Ethereum Sepolia | ENSv2 identities (`tradynt.eth`), Uniswap API swaps, Tradynt binary prediction market |
| Polygon mainnet (read-only) | Polymarket Gamma prices used as the "market-implied probability" reference |
| Hedera mainnet (read-only, see D1) | SaucerSwap price/volume history for indicators |

### Key rules
- The LLM only produces a structured `Analysis` object. It never builds, signs or submits a transaction.
- The risk engine is pure, deterministic TypeScript. Its verdict is final; the LLM cannot override it.
- A proposal stores the **exact** unsigned tx (Hedera bytes / EVM calldata) and its hash. Approval signs that hash. Any change (new quote, expired quote, changed amount) creates a new proposal; the old approval is void (fail-closed).
- The only server-held keys are: the HCS audit publisher and each agent's ENS status key (can only `setText` a few keys on its own resolver). Neither can move user funds.

---

## 2. Repository (pnpm workspaces, Node 22)

```
tradynt/
  apps/
    web/                      Next.js App Router, Tailwind, shadcn/ui, lightweight-charts
    worker/                   schedulers + agent loops
  packages/
    shared/                   types, zod schemas, chain ids, money math (bigint)
    database/                 supabase client + typed queries
    llm/                      provider abstraction (Anthropic default), structured output + Zod
    market-data/              hedera (saucerswap), prediction (polymarket gamma), news (gdelt, rss)
    strategy/                 momentum (EMA/RSI/ATR/regime), event-analysis (EV, edge)
    risk/                     deterministic risk engine + config
    execution/                hedera (agent kit RETURN_BYTES), uniswap (API), prediction (contract)
    ens/                      registration, resolver, permissions, consent, discovery
    audit/                    HCS publisher, hashing, replay assembly
    agents/                   momentum, news-trader, shared agent runtime
  contracts/                  Foundry: BinaryMarket (Sepolia)
  supabase/migrations/
  docs/  README.md  FEEDBACK.md
```

Folding `hedera/audit` into `packages/audit` and dropping the separate `research` agent keeps the scope deliverable in 6 days.

---

## 3. Agents

Common interface:

```ts
interface Agent {
  id: "momentum" | "news" | "risk";
  ensName: string;                          // momentum.tradynt.eth
  tick(ctx: AgentContext): Promise<AgentDecision>;   // never signs
}
type AgentDecision = {
  action: "BUY" | "SELL" | "HOLD" | "BUY_YES" | "BUY_NO" | "SELL_POSITION";
  confidence: number;                       // 0–100, from LLM, capped by quant agreement
  inputsHash: string;                       // hash of market snapshot + headlines used
  analysis: Analysis;                       // Zod-validated LLM output
  draft?: TradeDraft;                       // amounts/route; risk engine decides if it becomes a proposal
};
```

### 3.1 Momentum Trader (Hedera)
- Pairs: HBAR/SAUCE, HBAR/USDC on SaucerSwap (allowlist).
- Every 60s: price, 1m/5m/1h candles, volume, liquidity, quoted price impact.
- Indicators (quant, deterministic): EMA20, EMA50, RSI14, ATR14, volume ratio (vol / 20-period avg).
- Regime: bullish (EMA20>EMA50, slope>0, RSI 50–70), bearish (mirror), high-vol (ATR% > threshold), else sideways.
- Signal: rule-based BUY/SELL/HOLD first; LLM receives the snapshot + signal and returns `{ regime, drivers[], risks[], invalidation, recommendation, confidence }`. If LLM disagrees with the quant signal → HOLD.
- Execution: SaucerSwap V2 `exactInput` via Hedera Agent Kit in RETURN_BYTES → bytes stored in proposal → HashPack signs → receipt verified via mirror node.

### 3.2 News Trader (prediction markets)
1. Ingest: GDELT DOC API + RSS every 2 min. Dedupe by URL + simhash of title. Store source, published time.
2. Extract (LLM, Zod): entities, dates, topic, claim type (`verified_fact | reported_claim | speculation`), credibility (source tier table), freshness.
3. Match: candidate Polymarket markets from Gamma (active, by tag/keyword) → LLM ranks relevance.
4. Estimate: LLM gives P(YES) with reasoning, conflicting reports, what would change the estimate.
5. Edge & EV (quant): `edge = p_est − p_market`; EV per $ after fees and our contract's spread; depth check.
6. Risk engine → proposal: BUY_YES / BUY_NO / SELL / HOLD.
7. Execution: on the **Tradynt BinaryMarket** on Sepolia, a mirror of the Polymarket market (same question, links to it), collateral = Sepolia USDC. Every position is labeled "Sepolia testnet position", and the reference price is labeled "Polymarket (read-only)".
8. Uniswap tie-in: if the user lacks USDC collateral, the agent proposes a WETH→USDC swap through the Uniswap API first.

### 3.3 Risk agent (`risk.tradynt.eth`)
Not an LLM. It is the deterministic engine exposed as an agent identity so other agents (and external A2A callers) can discover and query it.

---

## 4. Risk engine (`packages/risk`)

`evaluate(draft, portfolio, market, config, now) → { pass: boolean, checks: Check[] }`, every check recorded.

| Check | Default |
|---|---|
| Max trade allocation | 5% of portfolio |
| Max portfolio exposure | 25% |
| Max daily drawdown | 3% (blocks new trades for the day) |
| Max slippage | 0.5% |
| Max price impact | 0.5% |
| Min AI confidence | 75 |
| Max market-data age | 60s |
| Token / market allowlist | per chain |
| Min liquidity | per pair / market depth |
| Balance check | on-chain balance ≥ amount + fees |
| Duplicate proposal | same agent+market+side within cooldown |
| Daily trade count | 10 |
| Loss cooldown | 3 consecutive losses → 2h pause |
| Quote expiry | 30s (Uniswap/SaucerSwap quote) |
| Approval expiry | 2 min |
| Emergency stop | global kill switch row, checked at propose **and** at submit |

Fail-closed: any missing input → fail. Re-run at approval time with fresh data; if anything changed → proposal `invalidated`.

---

## 5. Approval & execution

States: `draft → risk_passed → pending_approval → signed → submitted → confirmed | failed | invalidated | expired`.

- **Hedera:** Agent Kit (RETURN_BYTES) builds the swap tx with the user's account as payer → bytes + hash stored → Approvals UI shows decoded tx (tokens, amounts, min out, router, fee) → HashPack signs & submits → worker verifies receipt + mirror node record → position updated.
- **Uniswap (Sepolia):** `POST /quote` → validate route, `minOut`, slippage, expiry → `/check_approval` (Permit2) → `/swap` returns calldata → stored → user signs in wallet (wagmi) → `waitForTransactionReceipt` → verify the Transfer logs match minOut.
- **Prediction (Sepolia):** proposal shows question, outcome, est. probability vs market, size, max payout, fees, liquidity → user approves USDC + `buy(marketId, outcome, amount, minShares)`.

---

## 6. ENSv2 identity (Sepolia)

Namespace: `tradynt.eth` (availability **[verify]**), owned by the user's wallet.

```
tradynt.eth                 owner: user wallet
├─ momentum.tradynt.eth     own PermissionedResolver; agent key: setText on agent.status, agent.endpoint.*
├─ news.tradynt.eth         own PermissionedResolver; agent key: same scoped keys
└─ risk.tradynt.eth         own PermissionedResolver
```

Flow (all real transactions, signed by the user's wallet in the UI):
1. Register `tradynt.eth` via ETHRegistrar (commit → wait → register, paid in Sepolia test USDC).
2. Deploy a UserRegistry subregistry (VerifiableFactory) and `setSubregistry` on `tradynt.eth`.
3. For each agent: `register(label, owner, registry, resolver, roleBitmap, expiry)` on the subregistry; deploy a PermissionedResolver for it; `setResolver`.
4. Write records (`setText`, `setAddress` for Sepolia + Hedera EVM alias).
5. **Enhanced Access Control demo:** `grantSetterRoles(setText(name,"agent.status",…), agentKey)` for each key the agent may update → the agent worker updates its own status → attempt to write the *other* agent's record reverts (shown in UI) → `revokeRoles(keccak256(key), ROLE_SET_TEXT, agentKey)` → next update reverts.
6. **Signed consent:** each agent wallet signs an EIP-712 `AgentBinding{ensName, wallet, chainId, issuedAt}`; signature stored in `agent.consent`; the directory verifies the signature before showing the wallet as linked.

Records per agent:
`description, url, avatar, agent.type, agent.version, agent.capabilities (JSON), agent.endpoint.mcp, agent.endpoint.a2a, agent.registry, agent.supportedChains (CAIP-2 list), agent.paymentAssets (CAIP-19 list), agent.status, agent.consent`, plus `addr` for each chain.
Whether an ENSIP or ERC-8004 registry key exists for agent records is **[verify]**; if so, use the standard keys and keep ours as aliases.

**Discovery:** the directory page resolves names live via the UniversalResolverV2 (viem `getEnsText`), filters by capability/network/asset, and shows "verified consent" badges. Endpoints: `GET /api/agents/:ens/agent-card` serves an A2A agent card; an MCP endpoint exposes read-only tools (`get_signal`, `get_risk_status`).

---

## 7. Uniswap

- Adapter: `packages/execution/uniswap` — `quote()`, `checkApproval()`, `buildSwap()`, `verifyReceipt()`.
- Used for: (a) News Trader collateral (WETH→USDC), (b) a cross-venue price check shown next to SaucerSwap prices (labeled as different chains).
- Deliverables: README section listing exact files, `FEEDBACK.md`, and the feedback form (https://developers.uniswap.org/hackathon-feedback) submitted with FEEDBACK.md linked.

---

## 8. Audit & Decision Replay

- One HCS topic. Messages: `{ v, type, agent, proposalId, hash, ts, chain, txId? }` for decision, risk_result, approval, submission, confirmation, failure.
- Full payloads live in Supabase; HCS holds the sha256 of the canonical JSON. Replay recomputes the hash and shows ✓ against the HCS message (mirror node link).
- Replay page: market snapshot → headlines → LLM analysis → signal → risk checks → approval (signature) → tx → outcome/P&L.

---

## 9. Database (Supabase, you run migrations)

```
agents(id, ens_name, kind, status, config jsonb)
ens_records(agent_id, key, value, tx_hash, updated_at)
agent_consents(agent_id, wallet, chain_id, signature, verified_at)
price_ticks(pair, source, network, price, liquidity, ts)
candles(pair, interval, open, high, low, close, volume, ts)
indicator_snapshots(pair, interval, ema20, ema50, rsi14, atr14, vol_ratio, regime, ts)
news_items(id, url, source, title, published_at, simhash, raw jsonb)
news_events(id, news_item_ids[], entities jsonb, topic, claim_type, credibility, extracted_at)
prediction_markets(id, venue, external_id, question, yes_price, liquidity, end_date, contract_market_id)
market_matches(event_id, market_id, relevance, rationale)
decisions(id, agent_id, action, confidence, inputs_hash, analysis jsonb, created_at)
risk_checks(decision_id, check, pass, value, limit)
proposals(id, decision_id, chain, venue, tx_payload, tx_hash_to_sign, quote jsonb, status, expires_at)
approvals(proposal_id, wallet, signature, approved_at)
executions(proposal_id, tx_id, status, receipt jsonb, confirmed_at)
positions(id, agent_id, chain, asset_or_market, side, size, entry, status, realized_pnl)
portfolio_snapshots(wallet, chain, value_usd, ts)
audit_events(id, type, ref_id, payload_hash, hcs_topic, hcs_seq, consensus_ts)
risk_config(key, value, updated_at)   kill_switch(active, reason, updated_at)
```

---

## 10. Security & execution risks

| Risk | Mitigation |
|---|---|
| Prompt injection via headlines | Headlines go in a delimited data block; LLM output is schema-only; risk engine ignores LLM text. |
| LLM hallucinated confidence | Confidence capped when quant signal disagrees; min 75. |
| Stale/manipulated testnet prices | Max data age 60s; price impact cap; quote re-fetched at approval. |
| Tx swapped between approval and signing | Approval binds to hash of exact bytes; UI decodes those bytes, not a summary. |
| Server keys | Only HCS publisher + ENS status keys, both scoped, no funds. |
| ENS resolver over-permission | One resolver per agent; key-scoped `grantSetterRoles`. |
| Faked results | Every tx shown links to HashScan / Etherscan; nothing is displayed without a receipt. |

---

## 11. Schedule (6 days)

| Day | Deliverable | Acceptance |
|---|---|---|
| **Dec 4–5 — Spikes + scaffold** | Monorepo, Supabase schema, wallets. Spikes: (1) SaucerSwap testnet swap via RETURN_BYTES signed in HashPack; (2) Uniswap API Sepolia quote+swap; (3) ENSv2 register `tradynt.eth` + one subname + setText; (4) Gamma read; (5) HCS publish. | Each spike has a real tx hash. Any failing spike switches to its fallback immediately. |
| Dec 5–6 — Momentum | Data, indicators, regime, LLM analysis, risk engine, proposals, Approvals UI, real swap, HCS logs. | A signal → proposal → HashPack-signed swap confirmed on HashScan, logged to HCS. |
| Dec 7 — ENS | Subregistry, 3 agent subnames, per-agent resolvers, records, EAC grant/deny/revoke, consent, directory. | Directory resolves live; revoke demo reverts on-chain. |
| Dec 8 — News + Uniswap | Ingestion, matching, estimates, BinaryMarket contract deployed, positions; Uniswap collateral swap. | One YES/NO position bought on Sepolia; one Uniswap swap confirmed. |
| Dec 9 — Replay + polish | Decision Replay with HCS hash check, Overview, Activity, Risk Center. | Replay of a real trade verifies ✓. |
| Dec 10 — Ship | README (integration file map), FEEDBACK.md, feedback form, 5-min video, deploy. | Public repo + live URL submitted. |

**Cut if behind (in order):** Markets page, Settings page, MCP endpoint (keep A2A card), position SELL before resolution, Playwright e2e (keep Vitest on risk/indicators).

---

## 12. Decisions (approved 2026-12-04)

Approved: D1 mainnet data + testnet execution, D2 own Sepolia BinaryMarket, D3 Claude, D4 Supabase/Vercel/Railway/public repo, D5 HashPack + MetaMask/Rabby, D6 solo.

Spike results (Dec 4):
- SaucerSwap mainnet `FIVEMIN` candles for SAUCE: 347 of 576 have zero volume → indicators are noise. `HOUR`: 12 of 144 empty → usable. **Signals use hourly candles**; the live price is re-checked every 60s for the data-freshness rule.
- Testnet execution pool: SaucerSwap V2 pool #1 WHBAR `0.0.15058` / SAUCE `0.0.1183558`, fee 3000, liquidity > 0.
- Polymarket Gamma read works without a key.
- Uniswap API rejects requests without an API key.

Original decision list:

- **D1 — Momentum data source.** Testnet SaucerSwap has almost no real trading, so EMA/RSI on it would be noise. Recommended: compute indicators from **mainnet SaucerSwap read-only data**, execute the matching pair on **testnet**, label both clearly.
- **D2 — Prediction execution.** Recommended: our own **Sepolia BinaryMarket** mirroring real Polymarket markets (we control liquidity and resolution; fully real txs). Alternative: Polymarket NEX sandbox on Amoy (unknown access, Polygon, not Sepolia).
- **D3 — LLM provider.** Recommended: Anthropic (Claude) behind the abstraction.
- **D4 — Infra.** New Supabase project, web on Vercel, worker on Railway, public GitHub repo under `genesisbarrios`.
- **D5 — Wallets.** HashPack (Hedera testnet) + MetaMask/Rabby (Sepolia); test funds from faucets.
- **D6 — Team.** Solo or team affects finalist payout and how much of §11 fits.
