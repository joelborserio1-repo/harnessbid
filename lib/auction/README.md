# HarnessBid auction engine

Server-authoritative bidding core. The rules it implements are the "Auction rules" section
of the v1 product requirements document (kept outside this repository).

| File | Role |
| --- | --- |
| `types.ts` | Lot config, state, commands, events (money in integer cents, time in epoch ms) |
| `increments.ts` | Increment tables and the default AUD table |
| `engine.ts` | Pure core: `decide`, `evolve`, `replay`, `verifyLog`, `publicView`, `proxyPrice` |
| `canonical.ts`, `hash.ts` | Canonical JSON and the per-lot SHA-256 hash chain |
| `store.ts` | Postgres store: row lock per lot, DB clock, append-only events, idempotency, outbox |
| `http.ts`, `auth.ts`, `db.ts` | Bid API handlers, session check (Better Auth cookie), shared pool |
| `relay.ts` | Outbox relay: sends committed lot updates with Postgres `NOTIFY` (at-least-once) |
| `scheduler.ts` | Opens and closes lots on time; safe to run on several workers |

Related code outside this folder:

| File | Role |
| --- | --- |
| `lib/realtime/hub.ts` | One `LISTEN` connection per app server; fans updates out to browsers |
| `app/api/lots/[lotId]/stream` | Server-Sent Events stream of a lot's public state |
| `components/auction/` | Live lot screen: stream hook (polling fallback), bid form, history |
| `lib/notify/lot-notifier.ts` | Turns lot events into notifications and emails |
| `scripts/engine-worker.ts` | The worker: scheduler, relay, notifier, closing-soon alerts, email |

## API

- `POST /api/lots/:lotId/bids` with the session cookie, `Idempotency-Key: <new UUID per bid>`
  and body `{"maxCents": 250000}` (whole dollars). 201 accepted, 200 retry of an earlier
  request, 401/400/404, 403 (no two-factor, step-up needed over A$50,000, not approved, over
  limit, vendor-connected), 409 (lot not open or closed, must raise, key reused),
  422 (below minimum), 429 (rate limited).
- `GET /api/lots/:lotId`: public lot state, plus `youLead` for the signed-in viewer. Never
  includes maximums or bidder identities.
- `GET /api/lots/:lotId/stream`: Server-Sent Events. Event `lot` carries the public state and
  `serverNow`; clients ignore any update whose `seq` isn't newer than what they show.

## Real-time path

bid committed → `engine_outbox` row (same transaction) → worker relay → publisher → browsers.

- Default publisher: `pg_notify('lot_updates')` → each app server's hub → SSE to browsers
  watching that lot. Behind nginx, `X-Accel-Buffering: no` is sent; other proxies may need
  buffering turned off for `/api/lots/*/stream`.
- Optional: Centrifugo (`lib/realtime/centrifugo.ts`), when `CENTRIFUGO_API_URL` and
  `CENTRIFUGO_API_KEY` are set. The worker then publishes to both, so SSE clients keep
  working during a switch-over; browsers use it when `NEXT_PUBLIC_CENTRIFUGO_URL` is set.

A failed publish leaves the batch unpublished and the relay retries it; every message
carries the lot's `seq`, and browsers ignore anything not newer. If no live feed connects
within 6 seconds the browser polls `GET /api/lots/:lotId` every 5 s (it returns `serverNow`
for the countdown).

## Pauses and the watchdog

`pause` takes an optional `effectiveFrom`. The platform watchdog (`lib/ops/watchdog.ts`,
actor `WATCHDOG_ACTOR_ID`) uses it after a database outage to backdate the pause to when
the outage began, so `resume` extends the close by the whole outage. The backdated time is
stored on the `lot_paused` event as `pausedFrom` (only when set, so older logs hash the
same), can't be in the future, before opening or at/after the close, and the store never
backdates past the lot's last accepted change. `publicView` reports `pausedByPlatform` so
the lot screen can say a technical check (not the auctioneer) paused bidding.

## Staff commands

Run from the live control room (`lib/control-room.ts`), always with a reason:

- `extend` moves the close of an open or paused lot by 1 minute to 24 hours. It's logged as
  `lot_extended` with `actorId` and `reason`; a soft-close extension has neither, so the audit
  can tell them apart and still rejects a standalone unattributed one.
- `void_bid` (two-person) retracts one accepted bid. The store reads the standing bids from the
  log under the lot lock and the engine recomputes leader, runner-up and price from them alone
  (`recomputePosition`), as if the bid was never placed; the price can go down. `bid_voided`
  records the result, and `verifyLog` re-derives it.
- `void_lot` (two-person) withdraws an open, paused or closed lot (`lot_voided`).
- Both void commands carry `actorId` (requester) and `approverId`; the engine refuses them when
  they're the same.

## Running it

```bash
npm run db:migrate
npm run worker          # keep running alongside npm run dev
```

Needs `DATABASE_URL` (see `.env.example`). Several workers can run at once safely: the
scheduler and relay re-check under row locks, the notifier cursor is locked, the watchdog's
steps are idempotent (one open incident at a time), and pg-boss hands each job to one worker.

## Tests

```bash
npm run test:engine          # unit + property tests (no database needed)
npm run typecheck:engine
```

Postgres integration tests (they drop and recreate the schema of the target database):

```bash
createdb harnessbid_engine_test
HARNESSBID_TEST_DATABASE_URL=postgres:///harnessbid_engine_test npm test
```

`concurrency.integration.test.ts` fires hundreds of simultaneous bids (one lot, a bidding war
for the same amount, and 20 lots at once) and checks every log verifies and replays, prices
never fall, nothing is lost or duplicated, and there's exactly one leader. Every closed lot
is also audited in production (`npm run audit:lots`).

## Not built yet

- Payments and KYC (settlement under the facilitator model is in `lib/settlements.ts`)
- Real email sending (the worker prints emails), SMS and push alerts
