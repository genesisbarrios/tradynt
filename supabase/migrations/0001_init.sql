-- Tradynt initial schema. Run in the Supabase SQL editor (or `supabase db push`).
-- The web app reads through API routes with the service role; RLS is on with no public policies.


-- ── Agents & ENS identity ────────────────────────────────────────────────
create table agents (
  id text primary key,                         -- 'momentum' | 'news' | 'risk'
  ens_name text unique,                        -- momentum.tradynt.eth
  kind text not null,
  status text not null default 'active',       -- active | paused
  config jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create table ens_records (
  agent_id text references agents(id) on delete cascade,
  key text not null,
  value text not null,
  tx_hash text,
  updated_at timestamptz not null default now(),
  primary key (agent_id, key)
);

create table agent_consents (
  id uuid primary key default gen_random_uuid(),
  agent_id text references agents(id) on delete cascade,
  wallet text not null,
  chain_id bigint not null,
  signature text not null,
  message jsonb not null,
  verified_at timestamptz
);

-- ── Market data ──────────────────────────────────────────────────────────
create table price_ticks (
  id bigserial primary key,
  pair text not null,                          -- 'SAUCE/HBAR'
  source text not null,                        -- 'saucerswap-mainnet' | 'saucerswap-testnet' | 'uniswap-sepolia'
  price numeric not null,
  liquidity_usd numeric,
  ts timestamptz not null
);
create index on price_ticks (pair, ts desc);

create table candles (
  pair text not null,
  source text not null,
  interval text not null,                      -- 'HOUR'
  ts timestamptz not null,
  open numeric not null, high numeric not null, low numeric not null, close numeric not null,
  volume numeric not null,
  primary key (pair, source, interval, ts)
);

create table indicator_snapshots (
  id bigserial primary key,
  pair text not null,
  interval text not null,
  ema20 numeric, ema50 numeric, rsi14 numeric, atr14 numeric, atr_pct numeric, volume_ratio numeric,
  regime text not null,
  signal text not null,
  reasons jsonb not null default '[]',
  candle_ts timestamptz not null,
  created_at timestamptz not null default now()
);
create index on indicator_snapshots (pair, created_at desc);

-- ── News & prediction markets ────────────────────────────────────────────
create table news_items (
  id uuid primary key default gen_random_uuid(),
  url text unique not null,
  source text not null,
  source_tier int not null default 3,          -- 1 = primary/official, 2 = major wire, 3 = other
  title text not null,
  published_at timestamptz not null,
  simhash text,
  raw jsonb,
  ingested_at timestamptz not null default now()
);
create index on news_items (published_at desc);

create table news_events (
  id uuid primary key default gen_random_uuid(),
  news_item_ids uuid[] not null,
  summary text not null,
  entities jsonb not null default '[]',
  topic text,
  claim_type text not null,                    -- verified_fact | reported_claim | speculation
  credibility int not null,                    -- 0–100
  conflicting boolean not null default false,
  extracted_at timestamptz not null default now()
);

create table prediction_markets (
  id uuid primary key default gen_random_uuid(),
  venue text not null,                         -- 'polymarket' (reference) | 'tradynt-sepolia' (execution)
  external_id text not null,
  question text not null,
  url text,
  yes_price numeric,
  liquidity_usd numeric,
  end_date timestamptz,
  contract_market_id bigint,                   -- BinaryMarket id on Sepolia, if mirrored
  reference_market_id uuid references prediction_markets(id),
  resolved_outcome text,                       -- YES | NO | null
  updated_at timestamptz not null default now(),
  unique (venue, external_id)
);

create table market_matches (
  event_id uuid references news_events(id) on delete cascade,
  market_id uuid references prediction_markets(id) on delete cascade,
  relevance int not null,
  rationale text,
  primary key (event_id, market_id)
);

-- ── Decisions, risk, proposals, execution ────────────────────────────────
create table decisions (
  id uuid primary key default gen_random_uuid(),
  agent_id text references agents(id),
  action text not null,                        -- BUY | SELL | HOLD | BUY_YES | BUY_NO | SELL_POSITION
  confidence int,
  subject text not null,                       -- pair or market id
  inputs jsonb not null,                       -- snapshot the decision used (for replay)
  inputs_hash text not null,
  analysis jsonb,                              -- validated LLM output
  model text,
  hcs_seq bigint,
  created_at timestamptz not null default now()
);
create index on decisions (agent_id, created_at desc);

create table risk_checks (
  id bigserial primary key,
  decision_id uuid references decisions(id) on delete cascade,
  phase text not null,                         -- propose | approve | submit
  pass boolean not null,
  checks jsonb not null,
  config jsonb not null,
  created_at timestamptz not null default now()
);

create table proposals (
  id uuid primary key default gen_random_uuid(),
  decision_id uuid references decisions(id),
  agent_id text references agents(id),
  chain text not null,                         -- hedera-testnet | sepolia
  venue text not null,                         -- saucerswap | uniswap | tradynt-binary-market
  summary jsonb not null,                      -- human-readable decoded tx
  tx_payload text not null,                    -- unsigned bytes (base64) or calldata
  payload_hash text not null,                  -- sha256 of tx_payload; approval binds to this
  quote jsonb,
  quoted_at timestamptz,
  status text not null default 'pending_approval',
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index on proposals (status, created_at desc);

create table approvals (
  proposal_id uuid primary key references proposals(id),
  wallet text not null,
  payload_hash text not null,
  approved_at timestamptz not null default now()
);

create table executions (
  proposal_id uuid primary key references proposals(id),
  tx_id text not null,
  status text not null,                        -- submitted | confirmed | failed
  receipt jsonb,
  explorer_url text,
  submitted_at timestamptz not null default now(),
  confirmed_at timestamptz
);

create table positions (
  id uuid primary key default gen_random_uuid(),
  agent_id text references agents(id),
  chain text not null,
  asset text not null,                         -- token id or market id
  side text not null,                          -- LONG | YES | NO
  size numeric not null,
  entry_price numeric not null,
  cost_usd numeric not null,
  status text not null default 'open',         -- open | closed | resolved
  realized_pnl_usd numeric,
  opened_proposal_id uuid references proposals(id),
  closed_proposal_id uuid references proposals(id),
  opened_at timestamptz not null default now(),
  closed_at timestamptz
);

create table portfolio_snapshots (
  id bigserial primary key,
  wallet text not null,
  chain text not null,
  value_usd numeric not null,
  exposure_usd numeric not null,
  ts timestamptz not null default now()
);

-- ── Audit ────────────────────────────────────────────────────────────────
create table audit_events (
  id uuid primary key default gen_random_uuid(),
  local_seq bigserial,                         -- insertion order (several events can share a second)
  type text not null,
  agent_id text,
  ref_id text not null,
  payload jsonb not null,
  payload_hash text not null,
  hcs_topic text,
  hcs_seq bigint,
  hcs_tx_id text,
  hcs_error text,                              -- set when publishing to Hedera failed
  consensus_ts text,
  created_at timestamptz not null default now()
);
create index on audit_events (ref_id);

-- Inputs already analyzed (e.g. 'news:<url>'), so each headline costs at most one LLM pass.
create table seen_keys (
  key text primary key,
  seen_at timestamptz not null default now()
);

-- ── Risk configuration ───────────────────────────────────────────────────
create table risk_config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table kill_switch (
  id int primary key default 1 check (id = 1),
  active boolean not null default false,
  reason text,
  updated_at timestamptz not null default now()
);
insert into kill_switch (id, active) values (1, false);

insert into agents (id, ens_name, kind) values
  ('momentum', 'momentum.tradynt.eth', 'momentum-trader'),
  ('news', 'news.tradynt.eth', 'news-trader'),
  ('risk', 'risk.tradynt.eth', 'risk-engine');

-- RLS on everywhere; only the service role (server) reads/writes.
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;
