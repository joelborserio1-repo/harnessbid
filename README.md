# HarnessBid v2

Online auctions and marketplace for harness racing. Next.js app, Postgres, Better Auth
(email + authenticator-app two-factor), and a server-authoritative auction engine
(`lib/auction/README.md`).

The UI was started in [v0](https://v0.app/chat/projects/prj_S4mEng4IrAcMvqofDLsE5S4dHQGs); the
repository is linked to that project.

## Run it locally

Needs Node.js and a local Postgres server.

```bash
cp .env.example .env.local        # then set BETTER_AUTH_SECRET (openssl rand -hex 32)
createdb harnessbid_dev
npm install
npm run db:migrate
npm run db:seed                   # demo accounts, horses and sales (development only)
npm run dev                       # http://localhost:3000
npm run worker                    # in a second terminal: opens/closes lots, live updates, alerts
```

Demo accounts and the shared password are listed at the top of `scripts/seed.ts`. They all use
two-factor; get a current code with `npm run dev:totp -- <email>` (local database only).

The seeded live sale finishes about half an hour after seeding. For a fresh one:

```bash
npm run dev:live-sale             # opens in 30 s; first lot closes in 20 min
```

## What's where

| Area | Code |
| --- | --- |
| Auction engine, bid API, scheduler | `lib/auction`, `app/api/lots` |
| Live lot screen, real-time | `components/auction`, `lib/realtime`, `app/auctions/[id]` |
| Accounts, two-factor | `lib/auth`, `app/login`, `app/account/security` |
| Bidder registration and approval | `lib/registrations.ts`, `app/sale-events/[slug]/register`, `app/admin` |
| Listings, photos, vet documents | `lib/listings.ts`, `app/dashboard/listings`, `app/api/listings`, `app/api/documents` |
| Sale builder, catalogue | `lib/sales.ts`, `app/admin/sales`, `app/sale-events/[slug]` |
| Watchlist, notifications | `lib/watchlist.ts`, `lib/notify`, `app/watchlist`, `app/account/notifications` |
| Fees, settlement (buyers pay vendors directly) | `lib/fees.ts`, `lib/settlements.ts`, `app/account/{purchases,sales,payment-details}`, `app/admin/settlements`, `app/pricing` |
| Database schema | `db/migrations` |
| Old Supabase schema (reference only) | `legacy/supabase` |

## Checks

```bash
npm test                          # unit tests; Postgres tests run when the variable below is set
HARNESSBID_TEST_DATABASE_URL=postgres:///harnessbid_engine_test npm test
npx tsc --noEmit -p tsconfig.json
```

The Postgres tests drop and rebuild the schema of the database they're given; use a
throwaway one.

## Not built yet

Real email sending (the worker prints emails), SMS and push alerts, card billing for
HarnessBid's own fees (success fees are recorded and marked paid by staff), entry fees at
sale entry, KYC, two-person approval for voids, and admin controls during a live sale.

## How payment works (facilitator model)

HarnessBid never receives or holds sale money. When a lot sells, the worker opens a
settlement: the buyer sees the vendor's bank details in their account (never by email) and
pays the vendor directly within 2 business days; the buyer marks it paid, the vendor
confirms, then approves the HarnessWeb transfer. After the due time a vendor can report
non-payment, which suspends the buyer's bidding on every sale. A change to a vendor's bank
details takes effect after 48 hours. HarnessBid's tiered success fee is in `lib/fees.ts`.
