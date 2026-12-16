-- Live control room: two-person approvals for voids and retractions, and messages to the
-- bidders in a sale. Every request, decision and admin command is also in audit_log.

create table admin_approvals (
  id bigserial primary key,
  kind text not null check (kind in ('void_bid', 'void_lot')),
  lot_id uuid not null references lots(id) on delete restrict,
  -- void_bid: the seq of the accepted bid to retract.
  bid_seq bigint,
  reason text not null check (length(btrim(reason)) between 5 and 500),
  requested_by uuid not null references "user"(id),
  requested_at timestamptz not null default now(),
  -- Requests describe a live situation, so they lapse if nobody decides in time.
  expires_at timestamptz not null default now() + interval '2 hours',
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled', 'failed')),
  decided_by uuid references "user"(id),
  decided_at timestamptz,
  decision_note text,
  -- What happened when the approved command ran (engine result or the reason it failed).
  result jsonb,
  check ((kind = 'void_bid') = (bid_seq is not null)),
  -- The database also refuses self-approval, whatever the application does.
  check (decided_by is null or status = 'cancelled' or decided_by <> requested_by)
);
create index admin_approvals_pending_idx on admin_approvals (requested_at) where status = 'pending';
create index admin_approvals_lot_idx on admin_approvals (lot_id, requested_at desc);
-- One open request per bid, and one per lot void.
create unique index admin_approvals_one_open
  on admin_approvals (lot_id, kind, coalesce(bid_seq, 0)) where status = 'pending';

create table sale_announcements (
  id bigserial primary key,
  sale_event_id uuid not null references sale_events(id) on delete cascade,
  body text not null check (length(btrim(body)) between 1 and 280),
  created_by uuid not null references "user"(id),
  created_at timestamptz not null default now()
);
create index sale_announcements_sale_idx on sale_announcements (sale_event_id, created_at desc);

create index audit_log_created_idx on audit_log (created_at desc);
