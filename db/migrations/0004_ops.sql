-- Operations: worker heartbeats, platform incidents (watchdog pauses), event-log audits,
-- and the initial state of each lot so its log can be re-verified from the start.

create table system_heartbeats (
  node_id text primary key,
  kind text not null check (kind in ('worker', 'web')),
  started_at timestamptz not null,
  seen_at timestamptz not null,
  info jsonb not null default '{}'::jsonb
);

create table platform_incidents (
  id bigserial primary key,
  reason text not null check (reason in ('database_unavailable', 'database_slow', 'realtime_delayed')),
  -- When the fault began (for an outage, the last moment the database was known to be up).
  started_at timestamptz not null,
  detected_at timestamptz not null default now(),
  resolved_at timestamptz,
  lots_paused integer not null default 0,
  detail text
);
-- At most one open incident: workers race to open it, the loser reuses it.
create unique index platform_incidents_one_open on platform_incidents ((true)) where resolved_at is null;

alter table engine_lots add column initial_state jsonb;
-- Backfill lots whose close time has never moved: their initial state is recoverable.
update engine_lots l
   set initial_state = jsonb_build_object(
         'config', l.config, 'status', 'scheduled',
         'opensAt', (l.state->>'opensAt')::bigint, 'closesAt', (l.state->>'closesAt')::bigint,
         'pausedAt', null, 'pausedBy', null, 'priceCents', null, 'leaderId', null, 'leaderMaxCents', null,
         'leaderSeq', null, 'runnerUpMaxCents', null, 'bidCount', 0, 'lastSeq', 0, 'outcome', null)
 where not exists (
   select 1 from lot_events e where e.lot_id = l.lot_id and e.type in ('lot_extended', 'lot_resumed'));

create table lot_audits (
  lot_id uuid primary key references engine_lots(lot_id),
  audited_at timestamptz not null default now(),
  last_seq bigint not null,
  ok boolean not null,
  problems jsonb not null default '[]'::jsonb
);
