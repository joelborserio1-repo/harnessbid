-- HarnessBid auction engine (Phase 2, milestone 1)
--
-- 1. Closes two security holes in the v2 schema:
--    - browsers could insert bid rows directly (no amount, increment or ordering checks);
--    - every signed-in user could read every other user's email and phone.
-- 2. Adds the server-only auction engine tables: per-lot state under row lock,
--    an append-only hash-chained event log, idempotency records and an outbox.
--
-- Engine tables are written only by the server (service role / direct Postgres
-- connection). RLS is enabled with no client policies, so anon and authenticated
-- users cannot read or write them through the Supabase API.

-- ---------------------------------------------------------------------------
-- Security fixes to the v2 schema
-- ---------------------------------------------------------------------------

drop policy if exists "Authenticated users can place their own live bids" on public.bids;
revoke insert, update, delete on public.bids from anon, authenticated;

drop policy if exists "Profiles are readable by authenticated users" on public.profiles;
create policy "Users can read their own profile"
  on public.profiles for select
  to authenticated
  using (id = auth.uid() or public.is_admin());

alter table public.auctions alter column currency set default 'AUD';

-- BEGIN ENGINE CORE (also loaded by lib/auction integration tests)

create table if not exists public.sale_registrations (
  id uuid primary key default gen_random_uuid(),
  sale_event_id uuid not null,
  profile_id uuid not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'suspended')),
  limit_cents bigint not null default 0 check (limit_cents >= 0),
  connected_vendor_ids uuid[] not null default '{}',
  approved_by uuid,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (sale_event_id, profile_id)
);

create table if not exists public.engine_lots (
  lot_id uuid primary key,
  sale_event_id uuid,
  tenant_id uuid,
  config jsonb not null,
  state jsonb not null,
  last_seq bigint not null default 0,
  last_hash text not null default repeat('0', 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.lot_events (
  lot_id uuid not null references public.engine_lots(lot_id),
  seq bigint not null check (seq > 0),
  type text not null,
  actor_id uuid,
  payload jsonb not null,
  occurred_at timestamptz not null,
  prev_hash text not null,
  hash text not null,
  recorded_at timestamptz not null default now(),
  primary key (lot_id, seq)
);

create table if not exists public.bid_commands (
  idempotency_key uuid primary key,
  lot_id uuid not null references public.engine_lots(lot_id),
  bidder_id uuid not null,
  max_cents bigint not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.engine_outbox (
  id bigserial primary key,
  topic text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  published_at timestamptz
);

create index if not exists engine_outbox_unpublished_idx on public.engine_outbox (id) where published_at is null;
create index if not exists sale_registrations_profile_idx on public.sale_registrations (profile_id);
-- Scheduler lookups: lots waiting to open or close.
create index if not exists engine_lots_due_idx
  on public.engine_lots ((state->>'status'), ((state->>'closesAt')::bigint))
  where state->>'status' in ('scheduled', 'open');

-- The event log is append-only: no updates or deletes, ever.
create or replace function public.lot_events_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'lot_events is append-only (% blocked)', tg_op;
end;
$$;

drop trigger if exists lot_events_no_update on public.lot_events;
create trigger lot_events_no_update
  before update or delete on public.lot_events
  for each row execute function public.lot_events_append_only();

-- END ENGINE CORE

-- ---------------------------------------------------------------------------
-- Links to the v2 schema and access control (Supabase only)
-- ---------------------------------------------------------------------------

alter table public.engine_lots
  add constraint engine_lots_auction_fk foreign key (lot_id) references public.auctions(id) on delete restrict;
alter table public.engine_lots
  add constraint engine_lots_sale_event_fk foreign key (sale_event_id) references public.sale_events(id) on delete restrict;
alter table public.sale_registrations
  add constraint sale_registrations_sale_event_fk foreign key (sale_event_id) references public.sale_events(id) on delete cascade;
alter table public.sale_registrations
  add constraint sale_registrations_profile_fk foreign key (profile_id) references public.profiles(id) on delete cascade;

alter table public.sale_registrations enable row level security;
alter table public.engine_lots enable row level security;
alter table public.lot_events enable row level security;
alter table public.bid_commands enable row level security;
alter table public.engine_outbox enable row level security;

revoke all on public.engine_lots, public.lot_events, public.bid_commands, public.engine_outbox from anon, authenticated;

-- Bidders may see and request their own registration; approval is server/admin only.
create policy "Users read their own sale registrations"
  on public.sale_registrations for select
  to authenticated
  using (profile_id = auth.uid() or public.is_admin());

create policy "Users request registration for themselves"
  on public.sale_registrations for insert
  to authenticated
  with check (profile_id = auth.uid() and status = 'pending' and limit_cents = 0 and approved_by is null);

create trigger set_sale_registrations_updated_at
  before update on public.sale_registrations
  for each row execute function public.set_updated_at();
