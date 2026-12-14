-- HarnessBid core schema (plain Postgres; access control is enforced by the server, not the browser).

alter table "user" alter column "role" set default 'member';
alter table "user" add constraint user_role_check check ("role" in ('member', 'admin'));
alter table "user" alter column "twoFactorEnabled" set default false;

create table email_outbox (
  id bigserial primary key,
  to_address text not null,
  subject text not null,
  body_text text not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  attempts int not null default 0,
  last_error text
);
create index email_outbox_unsent_idx on email_outbox (id) where sent_at is null;

-- Every admin and vendor action that matters is recorded here.
create table audit_log (
  id bigserial primary key,
  actor_id uuid references "user"(id),
  action text not null,
  target_type text not null,
  target_id text not null,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_log_target_idx on audit_log (target_type, target_id);

create table categories (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  category_type text not null check (category_type in ('horse', 'marketplace')),
  sort_order int not null default 0,
  is_active boolean not null default true
);

create table seller_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null unique references "user"(id) on delete restrict,
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  display_name text not null,
  bio text,
  logo_key text,
  website_url text,
  location_text text,
  account_type text not null default 'individual' check (account_type in ('individual', 'trainer', 'stud', 'enterprise')),
  verification_status text not null default 'unverified' check (verification_status in ('unverified', 'pending', 'verified', 'rejected')),
  response_time_label text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table horses (
  id uuid primary key default gen_random_uuid(),
  seller_account_id uuid not null references seller_accounts(id) on delete restrict,
  category_id uuid references categories(id),
  slug text not null unique,
  name text not null,
  microchip text,
  sex text not null check (sex in ('colt', 'filly', 'gelding', 'mare', 'stallion')),
  foaled_year int check (foaled_year between 1990 and 2100),
  colour text,
  sire text,
  dam text,
  dam_sire text,
  best_mile text,
  race_record text,
  description text,
  location_text text,
  specs jsonb not null default '[]',
  status text not null default 'draft' check (status in ('draft', 'pending_review', 'published', 'rejected', 'withdrawn', 'sold')),
  moderation_note text,
  reviewed_by uuid references "user"(id),
  reviewed_at timestamptz,
  view_count int not null default 0,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index horses_seller_idx on horses (seller_account_id);
create index horses_status_idx on horses (status);

create table horse_media (
  id uuid primary key default gen_random_uuid(),
  horse_id uuid not null references horses(id) on delete cascade,
  kind text not null default 'photo' check (kind in ('photo', 'video')),
  storage_key text not null,
  width int,
  height int,
  position int not null default 0,
  is_primary boolean not null default false,
  created_at timestamptz not null default now()
);
create index horse_media_horse_idx on horse_media (horse_id, position);

-- Vet and x-ray documents: private files, shown only to approved bidders; every view logged.
create table horse_documents (
  id uuid primary key default gen_random_uuid(),
  horse_id uuid not null references horses(id) on delete cascade,
  kind text not null check (kind in ('vet_report', 'xray', 'other')),
  title text not null,
  storage_key text not null,
  content_type text not null,
  uploaded_by uuid not null references "user"(id),
  created_at timestamptz not null default now()
);

create table document_views (
  id bigserial primary key,
  document_id uuid not null references horse_documents(id) on delete cascade,
  user_id uuid not null references "user"(id),
  ip_address text,
  viewed_at timestamptz not null default now()
);

create table sale_events (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text not null,
  description text,
  hero_image_key text,
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'live', 'closed', 'cancelled')),
  timezone text not null default 'Australia/Sydney',
  opens_at timestamptz,
  first_close_at timestamptz,
  close_gap_seconds int not null default 120 check (close_gap_seconds between 0 and 3600),
  soft_close_seconds int not null default 120 check (soft_close_seconds between 0 and 1800),
  increments jsonb,
  conditions text,
  created_by uuid references "user"(id),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (first_close_at is null or opens_at is null or first_close_at > opens_at)
);

-- Catalogue entry for a horse in a sale. Live bidding state lives in engine_lots (same id).
create table lots (
  id uuid primary key default gen_random_uuid(),
  sale_event_id uuid not null references sale_events(id) on delete cascade,
  horse_id uuid not null references horses(id) on delete restrict,
  lot_number int not null check (lot_number > 0),
  start_cents bigint not null check (start_cents > 0 and start_cents % 100 = 0),
  reserve_cents bigint check (reserve_cents is null or (reserve_cents > 0 and reserve_cents % 100 = 0)),
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'withdrawn')),
  withdrawn_reason text,
  withdrawn_by uuid references "user"(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (sale_event_id, lot_number),
  unique (sale_event_id, horse_id)
);

-- Equipment marketplace (existing v2 pages). Buy-now only; no bidding.
create table marketplace_listings (
  id uuid primary key default gen_random_uuid(),
  seller_account_id uuid not null references seller_accounts(id) on delete restrict,
  category_id uuid references categories(id),
  slug text not null unique,
  title text not null,
  description text,
  price_cents bigint not null check (price_cents >= 0),
  condition text not null default 'used' check (condition in ('new', 'like_new', 'used', 'not_applicable')),
  location_text text,
  shipping_available boolean not null default false,
  image_keys text[] not null default '{}',
  specs jsonb not null default '[]',
  status text not null default 'draft' check (status in ('draft', 'pending_review', 'published', 'sold', 'withdrawn')),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table watchlist (
  user_id uuid not null references "user"(id) on delete cascade,
  lot_id uuid not null references lots(id) on delete cascade,
  created_at timestamptz not null default now(),
  closing_alert_sent_at timestamptz,
  primary key (user_id, lot_id)
);

create table notification_preferences (
  user_id uuid primary key references "user"(id) on delete cascade,
  email boolean not null default true,
  sms boolean not null default false,
  push boolean not null default false,
  updated_at timestamptz not null default now()
);

create table notifications (
  id bigserial primary key,
  user_id uuid not null references "user"(id) on delete cascade,
  kind text not null,
  title text not null,
  body text not null,
  link text,
  lot_id uuid references lots(id) on delete set null,
  dedupe_key text unique,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index notifications_user_idx on notifications (user_id, id desc);

-- Progress markers for background processors (e.g. the notifier's position in lot_events).
create table worker_cursors (
  name text primary key,
  position bigint not null default 0,
  updated_at timestamptz not null default now()
);

create or replace function set_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger seller_accounts_updated before update on seller_accounts for each row execute function set_updated_at();
create trigger horses_updated before update on horses for each row execute function set_updated_at();
create trigger sale_events_updated before update on sale_events for each row execute function set_updated_at();
create trigger lots_updated before update on lots for each row execute function set_updated_at();
create trigger marketplace_listings_updated before update on marketplace_listings for each row execute function set_updated_at();

insert into categories (slug, name, category_type, sort_order) values
  ('racehorses', 'Racehorses', 'horse', 1),
  ('broodmares', 'Broodmares', 'horse', 2),
  ('yearlings', 'Yearlings and weanlings', 'horse', 3),
  ('stallions', 'Stallions', 'horse', 4),
  ('carts-and-sulkies', 'Carts and sulkies', 'marketplace', 10),
  ('harness-and-gear', 'Harness and gear', 'marketplace', 11),
  ('floats-and-trucks', 'Floats and trucks', 'marketplace', 12),
  ('stable-equipment', 'Stable equipment', 'marketplace', 13);
