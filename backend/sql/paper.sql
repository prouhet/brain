-- Paper trading game (reelcall.app/paper.html). Applied as migration "paper_trading_tables" (Dec 26 2026).
-- Fictional money only: nothing here talks to a broker, and the function that reads and writes these tables (backend/paper) places no real orders.
-- Every table is owner-keyed (one owner today) and closed to the public: row level security is on with no policies, so only the edge function's
-- service-role key can read or write them.

-- One account per owner: the fictional starting cash, what is left after fills, and the rules the player set for himself.
create table if not exists public.paper_accounts (
  owner       text primary key,
  start_cash  numeric not null default 30000,
  cash        numeric not null default 30000,
  started_at  timestamptz not null default now(),
  spy_start   numeric,                       -- SPY's price on the first day, so the page can show "vs just holding SPY"
  rules       jsonb not null default '{}'::jsonb,   -- risk_pct, max_positions, max_position_pct, grad { trades, discipline, avg_r, max_dd_pct }
  updated_at  timestamptz not null default now()
);

-- Every order ever placed. pending = waiting for its parent entry to fill (bracket exits); working = live; the rest are final.
create table if not exists public.paper_orders (
  id            uuid primary key default gen_random_uuid(),
  owner         text not null,
  symbol        text not null,
  side          text not null check (side in ('buy','sell')),
  qty           integer not null check (qty > 0),
  type          text not null check (type in ('market','limit','stop','stop_limit')),
  limit_price   numeric,
  stop_price    numeric,
  tif           text not null default 'day' check (tif in ('day','gtc')),
  status        text not null default 'working' check (status in ('pending','working','filled','canceled','rejected','expired')),
  group_id      uuid,
  group_kind    text check (group_kind in ('oco','bracket')),
  parent_id     uuid,
  role          text not null default 'entry' check (role in ('entry','stop','target','exit')),
  setup_id      uuid,                        -- the Randy setup this came from, if any
  plan          jsonb,                       -- Randy's entry, stop and targets as they were when the order was placed
  triggered     boolean not null default false,
  created_at    timestamptz not null default now(),
  activated_at  timestamptz,
  filled_at     timestamptz,
  fill_price    numeric,
  closed_reason text,
  changes       jsonb not null default '[]'::jsonb   -- every change to the price or size, for the discipline check on moved stops
);
create index if not exists paper_orders_owner_status on public.paper_orders (owner, status);

-- One row per round trip in one symbol: opened by the first buy, closed when the shares are back to zero. The lesson lives on it.
create table if not exists public.paper_trades (
  id              uuid primary key default gen_random_uuid(),
  owner           text not null,
  symbol          text not null,
  status          text not null default 'open' check (status in ('open','closed')),
  opened_at       timestamptz not null,
  closed_at       timestamptz,
  qty_open        integer not null,
  qty_max         integer not null,
  avg_entry       numeric not null,
  sold_qty        integer not null default 0,
  sold_value      numeric not null default 0,
  realized        numeric not null default 0,
  plan            jsonb,
  equity_at_open  numeric,
  exit_kind       text,
  r_multiple      numeric,
  flags           jsonb not null default '{}'::jsonb,
  lesson          jsonb
);
create index if not exists paper_trades_owner_status on public.paper_trades (owner, status);

create table if not exists public.paper_fills (
  id        uuid primary key default gen_random_uuid(),
  owner     text not null,
  order_id  uuid,
  trade_id  uuid,
  symbol    text not null,
  side      text not null,
  qty       integer not null,
  price     numeric not null,
  at        timestamptz not null,
  role      text
);
create index if not exists paper_fills_owner_at on public.paper_fills (owner, at);

-- One row per day: account value and SPY, for the equity line and the drawdown.
create table if not exists public.paper_snapshots (
  owner   text not null,
  day     date not null,
  equity  numeric not null,
  cash    numeric not null,
  spy     numeric,
  primary key (owner, day)
);

-- The TSP sleeve: a second fictional portfolio of the five TSP funds.
create table if not exists public.paper_tsp (
  owner          text primary key,
  base           numeric not null default 100000,
  started_day    date not null,
  units          jsonb not null,              -- not used by the function (the balance is replayed from base, initial_alloc, moves and prices each time); kept so the live table matches
  initial_units  jsonb not null,              -- same: not used
  initial_alloc  jsonb not null,
  g_rate         numeric not null default 4,  -- % a year, the G Fund stand-in
  started_at     timestamptz not null default now()
);

create table if not exists public.paper_tsp_moves (
  id             uuid primary key default gen_random_uuid(),
  owner          text not null,
  requested_at   timestamptz not null default now(),
  effective_day  date not null,
  from_alloc     jsonb,
  to_alloc       jsonb not null,
  note           text,
  status         text not null default 'pending' check (status in ('pending','done','rejected')),
  value_at_move  numeric,
  done_at        timestamptz,
  reason         text
);
create index if not exists paper_tsp_moves_owner on public.paper_tsp_moves (owner, requested_at);

alter table public.paper_accounts       enable row level security;
alter table public.paper_orders         enable row level security;
alter table public.paper_trades         enable row level security;
alter table public.paper_fills          enable row level security;
alter table public.paper_snapshots      enable row level security;
alter table public.paper_tsp            enable row level security;
alter table public.paper_tsp_moves      enable row level security;
