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

Demo accounts and the shared password are listed at the top of `scripts/seed.ts`
(`admin2@example.test` is the second admin who approves voids; re-running `npm run db:seed` on an
already-seeded database adds just that account). They all use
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
| Buy now and offers (private treaty) | `lib/private-treaty.ts`, `app/horses/buy-now`, `app/account/offers`, `app/dashboard/listings/[id]` |
| Live control room, two-person voids, admin audit log | `lib/control-room.ts`, `app/admin/sales/[id]/live`, `app/admin/approvals`, `app/admin/audit` |
| Sale-day watchdog, health checks, log audit | `lib/ops`, `app/api/health`, `app/admin/status` |
| Background jobs (alerts, email) on pg-boss | `lib/jobs` |
| Error tracking and tracing (Sentry, OpenTelemetry) | `instrumentation.ts`, `instrumentation-client.ts`, `lib/ops/sentry-*.ts` |
| CI, containers | `.github`, `Dockerfile`, `docker-compose.yml`, `deploy/` |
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

Other checks:

```bash
npm run audit:lots                # re-check closed lots' event logs (add -- --all for every lot)
curl localhost:3000/api/health/ready   # database, worker heartbeat, live-update backlog, incidents
```

CI (`.github/workflows/ci.yml`) runs the typechecks, all tests against Postgres, the build,
`npm audit` (fails on critical issues in production packages) and both Docker image builds
on every pull request. It deploys nothing.

## Reliability and operations

Following the "Security, reliability and trust" section of the strategy doc:

- **Sale-day watchdog** (`lib/ops/watchdog.ts`, in every worker). If the database goes down
  for more than 10 s, is slow three checks running, or live updates fall more than 15 s
  behind, it pauses every open lot and opens an incident. After an outage the pause is
  backdated to the last good heartbeat, so each close is extended by the whole outage and a
  lot due to close during it doesn't close with bidders locked out. Lots resume after a
  minute of passing checks; an auctioneer's own pause is never resumed by it. Settings:
  `WATCHDOG_*` in `.env.example`. Status: `/admin/status`.
- **Event-log audit** (`lib/ops/audit.ts`). Every closed lot's hash chain, engine decisions
  and final result are re-checked about every 10 minutes; results show on `/admin/status`.
- **Job queue**: lot alerts and email run on [pg-boss](https://github.com/timgit/pg-boss)
  in our own Postgres (no Redis), with exponential-backoff retries and dead-letter queues.
  If the queue can't start, the worker sends them inline.
- **Error tracking and tracing**: Sentry (`SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`) and
  OpenTelemetry (`OTEL_EXPORTER_OTLP_ENDPOINT`), both off until set. Sentry is configured to
  collect no personal data. The worker logs JSON lines.
- **Live updates**: the app's own SSE stream by default; [Centrifugo](https://github.com/centrifugal/centrifugo)
  when `CENTRIFUGO_API_URL`/`CENTRIFUGO_API_KEY` (worker) and `NEXT_PUBLIC_CENTRIFUGO_URL`
  (browser) are set.

## Live control room

`/admin/sales/<sale id>/live` (linked from each published sale). It refreshes every 3 seconds.

- **Per lot**: pause, resume, extend the close (1 minute to 24 hours). Each needs a typed reason.
- **Whole sale**: pause every open lot, resume staff-paused lots (watchdog pauses are left to the
  watchdog), and message all bidders: a banner on every unfinished lot screen, delivered live
  through the outbox, plus an in-app notification to approved bidders.
- **Two-person commands**: retract an accepted bid, or void a lot after it opens (a closed result
  too, unless the vendor has confirmed payment). One admin requests with a reason; a different
  admin approves on the control room or `/admin/approvals`, and only then does the engine run it.
  The engine, the app and a database check all refuse self-approval; requests lapse after 2 hours.
  A retraction recomputes the lot from its remaining bids (the price can go down); a void
  withdraws the lot and cancels any open settlement. Both are events in the lot's hash-chained
  log (`bid_voided`, `lot_voided`, staff `lot_extended` with who and why), so the log audit
  re-checks them.
- **Admin audit log** at `/admin/audit`: every admin command, request and decision with its
  reason, filterable by action or target.

## Buy now and offers (private treaty)

Between sales, a vendor can list a published horse that isn't in an unfinished sale (a horse that
passed in or was withdrawn qualifies) from its listing page: a buy-now price, open offers with an
optional minimum, or both. Listings show at `/horses/buy-now`.

- A buyer (two-factor on, no non-payment suspension) makes an offer, open for 24, 48 or 72 hours.
  The vendor accepts, declines or counters; the buyer can accept, decline or counter back. Each
  side can withdraw its own open offer. One open offer per buyer per horse.
- Buy now, or accepting an offer, marks the listing and the horse sold and closes every other
  open offer, in one transaction under the listing's row lock (two buyers can't both win).
- The worker expires lapsed offers. Every step is in the audit log; both sides are notified.
- Payment isn't connected (no provider yet): the agreed sale is recorded, the vendor sees the
  buyer's contact details, and they arrange payment and the HarnessWeb transfer directly.
  `TODO(settlement)` in `lib/private-treaty.ts` marks where settlement plugs in.

## Containers

```bash
cp .env.example .env              # set BETTER_AUTH_SECRET and CENTRIFUGO_API_KEY
docker compose up --build         # Postgres, Centrifugo, migrations, worker, web on :3000
```

`docker build --target web` and `--target worker` build the two images on their own. The
compose file is for a local production-like stack; production uses managed Postgres
(Multi-AZ) per the strategy doc. Docker and Centrifugo weren't available where this was
written, so the images and compose file are checked by CI rather than run locally yet.

## Not built yet

Real email sending (the worker prints emails), SMS and push alerts, card billing for
HarnessBid's own fees (success fees are recorded and marked paid by staff), entry fees at
sale entry, KYC, a dispute workflow, step-up authentication for admin commands, and payment or
settlement for private-treaty (buy now and offer) sales.

## How payment works (facilitator model)

HarnessBid never receives or holds sale money. When a lot sells, the worker opens a
settlement: the buyer sees the vendor's bank details in their account (never by email) and
pays the vendor directly within 2 business days; the buyer marks it paid, the vendor
confirms, then approves the HarnessWeb transfer. After the due time a vendor can report
non-payment, which suspends the buyer's bidding on every sale. A change to a vendor's bank
details takes effect after 48 hours. HarnessBid's tiered success fee is in `lib/fees.ts`.
