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

bid committed → `engine_outbox` row (same transaction) → worker relay → `pg_notify('lot_updates')`
→ each app server's hub → SSE to browsers watching that lot. If the stream can't connect within
6 seconds (some proxies buffer or block it) the browser polls `GET /api/lots/:lotId` every 5 s.
Behind nginx, `X-Accel-Buffering: no` is sent; other proxies may need buffering turned off for
`/api/lots/*/stream`.

This needs no third-party real-time service. To run app servers in several regions, replace
`pgNotifyPublisher` with a hosted broker behind the same `Publisher` interface.

## Running it

```bash
npm run db:migrate
npm run worker          # keep running alongside npm run dev
```

Needs `DATABASE_URL` (see `.env.example`). Several workers can run at once safely.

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

## Not built yet

- Two-person approval for voids and cancellations; bid void via replay
- Admin controls on the live screen (pause, resume, withdraw after opening)
- Settlement, payments, KYC
- Real email sending (the worker prints emails), SMS and push alerts
