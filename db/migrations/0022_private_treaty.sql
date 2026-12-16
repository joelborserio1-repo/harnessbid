-- Private treaty: buy now and make an offer on published horses, between sales.
-- HarnessBid records the agreed sale; payment and settlement aren't connected yet.

create table private_listings (
  id uuid primary key default gen_random_uuid(),
  horse_id uuid not null references horses(id) on delete restrict,
  seller_id uuid not null references "user"(id) on delete restrict,
  buy_now_cents bigint check (buy_now_cents is null or (buy_now_cents > 0 and buy_now_cents % 100 = 0)),
  accepts_offers boolean not null default true,
  -- Offers below this are refused; null means any offer.
  min_offer_cents bigint check (min_offer_cents is null or (min_offer_cents > 0 and min_offer_cents % 100 = 0)),
  status text not null default 'active' check (status in ('active', 'sold', 'withdrawn')),
  buyer_id uuid references "user"(id),
  sold_price_cents bigint,
  sold_offer_id bigint,
  sold_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (buy_now_cents is not null or accepts_offers),
  check (min_offer_cents is null or buy_now_cents is null or min_offer_cents < buy_now_cents),
  check ((status = 'sold') = (buyer_id is not null and sold_price_cents is not null and sold_at is not null))
);
-- One live listing per horse.
create unique index private_listings_one_active on private_listings (horse_id) where status = 'active';
create index private_listings_active_idx on private_listings (created_at desc) where status = 'active';
create index private_listings_seller_idx on private_listings (seller_id, created_at desc);
create trigger private_listings_updated before update on private_listings for each row execute function set_updated_at();

-- Each row is one proposal. A buyer offers; the seller accepts, declines or counters (a new
-- row from the seller pointing at it); the buyer can accept, decline or counter that, and so on.
create table private_offers (
  id bigserial primary key,
  listing_id uuid not null references private_listings(id) on delete restrict,
  buyer_id uuid not null references "user"(id) on delete restrict,
  from_party text not null check (from_party in ('buyer', 'seller')),
  kind text not null default 'offer' check (kind in ('offer', 'counter', 'buy_now')),
  amount_cents bigint not null check (amount_cents > 0 and amount_cents % 100 = 0),
  message text check (message is null or length(message) <= 500),
  parent_id bigint references private_offers(id),
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'countered', 'withdrawn', 'expired', 'closed')),
  expires_at timestamptz not null,
  responded_at timestamptz,
  response_note text,
  created_at timestamptz not null default now()
);
-- At most one open proposal in each buyer's conversation about a listing.
create unique index private_offers_one_open on private_offers (listing_id, buyer_id) where status = 'pending';
create index private_offers_buyer_idx on private_offers (buyer_id, created_at desc);
create index private_offers_listing_idx on private_offers (listing_id, created_at desc);
create index private_offers_expiring_idx on private_offers (expires_at) where status = 'pending';

alter table private_listings add constraint private_listings_sold_offer_fk foreign key (sold_offer_id) references private_offers(id);
