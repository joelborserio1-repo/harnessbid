# HarnessBid auction engine

Server-authoritative bidding core for HarnessBid v1. The rules it implements are the
"Auction rules" section of the v1 product requirements document.

| File | Role |
| --- | --- |
| `types.ts` | Lot config, state, commands, events (money in integer cents, time in epoch ms) |
| `increments.ts` | Increment tables and the default AUD table |
| `engine.ts` | Pure core: `decide`, `evolve`, `replay`, `verifyLog`, `publicView`, `proxyPrice` |
| `canonical.ts`, `hash.ts` | Canonical JSON and the per-lot SHA-256 hash chain |
| `store.ts` | Postgres store: row lock per lot, DB clock, append-only events, idempotency, outbox |
| `http.ts`, `auth.ts`, `db.ts` | Bid API handlers, Supabase token check, server-only pool |
| `relay.ts` | Outbox relay to Supabase Realtime broadcast (at-least-once; clients dedupe by `seq`) |
| `scheduler.ts` | Opens and closes lots on time; safe to run on several workers |

## API

- `POST /api/lots/:lotId/bids` with `Authorization: Bearer <Supabase access token>`,
  `Idempotency-Key: <new UUID per bid>` and body `{"maxCents": 250000}`.
  201 accepted, 200 retry of an earlier request, 401/400/404, 403 (not approved, over limit,
  vendor-connected), 409 (lot not open or closed, must raise, key reused), 422 (below minimum).
- `GET /api/lots/:lotId`: public lot state. Never includes maximums or bidder identities.

Real-time: subscribe to the Supabase Realtime channel `lot:<lotId>`, event `lot_update`.

Worker: `npm run engine:worker` (needs `HARNESSBID_DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`).

Database: `supabase/migrations/202612140001_auction_engine.sql`. It also removes the v2
policy that let browsers insert bids and the one that exposed every profile.

## Tests

```bash
npm run test:engine          # unit + property tests (no database needed)
npm run typecheck:engine
```

Postgres integration tests (drop and recreate the engine tables in the target database):

```bash
createdb harnessbid_engine_test
HARNESSBID_TEST_DATABASE_URL=postgres:///harnessbid_engine_test npm run test:engine
```

## Not built yet

- Bid UI in the app (the live lot screen) and the browser Realtime subscription
- Rate limiting on the bid endpoint; staggered lot close times set by the sale builder
- The Supabase broadcast publisher has not been tried against a real Supabase project
- Two-person approval for voids and cancellations; bid void via replay
- Settlement, payments, KYC
