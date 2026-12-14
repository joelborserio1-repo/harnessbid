-- HarnessBid auction engine: per-lot state under row lock, append-only hash-chained
-- event log, idempotency records, outbox, and per-sale bidder registrations.
-- Written only by the server.

create table sale_registrations (
  id uuid primary key default gen_random_uuid(),
  sale_event_id uuid not null references sale_events(id) on delete cascade,
  user_id uuid not null references "user"(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'suspended')),
  requested_limit_cents bigint not null default 0 check (requested_limit_cents >= 0),
  limit_cents bigint not null default 0 check (limit_cents >= 0),
  -- Owners of vendor accounts in this sale the bidder declared a connection to (ACC-4).
  connected_vendor_ids uuid[] not null default '{}',
  connection_notes text,
  kyc_status text not null default 'not_started' check (kyc_status in ('not_started', 'pending', 'passed', 'failed')),
  accepted_conditions_at timestamptz,
  paddle_number int,
  reviewed_by uuid references "user"(id),
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (sale_event_id, user_id),
  unique (sale_event_id, paddle_number)
);
create index sale_registrations_user_idx on sale_registrations (user_id);
create index sale_registrations_pending_idx on sale_registrations (created_at) where status = 'pending';
create trigger sale_registrations_updated before update on sale_registrations for each row execute function set_updated_at();

create table engine_lots (
  lot_id uuid primary key references lots(id) on delete restrict,
  sale_event_id uuid references sale_events(id) on delete restrict,
  tenant_id uuid,
  config jsonb not null,
  state jsonb not null,
  last_seq bigint not null default 0,
  last_hash text not null default repeat('0', 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table lot_events (
  global_id bigserial unique,
  lot_id uuid not null references engine_lots(lot_id),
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

create table bid_commands (
  idempotency_key uuid primary key,
  lot_id uuid not null references engine_lots(lot_id),
  bidder_id uuid not null,
  max_cents bigint not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
create index bid_commands_rate_idx on bid_commands (bidder_id, created_at);

create table engine_outbox (
  id bigserial primary key,
  topic text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  published_at timestamptz
);

create index engine_outbox_unpublished_idx on engine_outbox (id) where published_at is null;
create index engine_lots_due_idx
  on engine_lots ((state->>'status'), ((state->>'closesAt')::bigint))
  where state->>'status' in ('scheduled', 'open');

-- The event log is append-only: no updates or deletes, ever.
create or replace function lot_events_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'lot_events is append-only (% blocked)', tg_op;
end;
$$;

create trigger lot_events_no_update
  before update or delete on lot_events
  for each row execute function lot_events_append_only();
