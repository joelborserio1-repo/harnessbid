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

- HTTP API (authenticated bid endpoint) and Supabase auth wiring
- Outbox relay to the real-time service, scheduler for opening and closing lots
- Two-person approval for voids and cancellations; bid void via replay
- Settlement, payments, KYC
