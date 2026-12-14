-- Settlement under the facilitator model ("Option A"): buyers pay vendors directly.
-- HarnessBid never receives sale money; it records the steps, shows the vendor's payment
-- details to the winning buyer, and charges only its own fees.

-- Where buyers pay the vendor. A change to existing details waits 48 hours before it
-- takes effect, so a hijacked account can't quietly redirect a buyer's payment.
create table vendor_payment_details (
  user_id uuid primary key references "user"(id) on delete cascade,
  account_name text not null,
  bsb text not null check (bsb ~ '^[0-9]{6}$'),
  account_number text not null check (account_number ~ '^[0-9]{5,10}$'),
  payid text,
  pending jsonb,
  pending_effective_at timestamptz,
  -- When a change (not the first set) last took effect; buyers are warned for 14 days after.
  details_changed_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((pending is null) = (pending_effective_at is null))
);

create table settlements (
  lot_id uuid primary key references lots(id) on delete restrict,
  sale_event_id uuid not null references sale_events(id) on delete restrict,
  buyer_id uuid not null references "user"(id) on delete restrict,
  vendor_id uuid not null references "user"(id) on delete restrict,
  price_cents bigint not null check (price_cents > 0),
  closed_at timestamptz not null,
  due_at timestamptz not null,
  status text not null default 'awaiting_payment'
    check (status in ('awaiting_payment', 'buyer_reported_paid', 'paid', 'defaulted', 'cancelled')),
  buyer_reported_at timestamptz,
  vendor_confirmed_at timestamptz,
  defaulted_at timestamptz,
  default_note text,
  overdue_notified_at timestamptz,
  -- HarnessBid's own fee to the vendor (GST inclusive). Card billing is not connected yet:
  -- 'due' means it is owed and will be invoiced.
  success_fee_cents bigint not null check (success_fee_cents >= 0),
  fee_status text not null default 'due' check (fee_status in ('due', 'charged', 'waived', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index settlements_buyer_idx on settlements (buyer_id, closed_at desc);
create index settlements_vendor_idx on settlements (vendor_id, closed_at desc);
create index settlements_open_idx on settlements (due_at) where status in ('awaiting_payment', 'buyer_reported_paid');
create trigger settlements_updated before update on settlements for each row execute function set_updated_at();

-- A buyer who doesn't pay loses bidding rights on every sale until staff lift it.
create table bidder_suspensions (
  id bigserial primary key,
  user_id uuid not null references "user"(id) on delete cascade,
  reason text not null,
  lot_id uuid references lots(id) on delete set null,
  created_at timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_by uuid references "user"(id)
);
create index bidder_suspensions_active_idx on bidder_suspensions (user_id) where lifted_at is null;
