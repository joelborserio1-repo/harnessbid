/**
 * Watchdog against a real Postgres (skipped without HARNESSBID_TEST_DATABASE_URL).
 * A database outage is simulated by a pool wrapper that fails every call while "down".
 */
import { Pool } from "pg"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { replay, verifyLog } from "@/lib/auction/engine"
import { DEFAULT_INCREMENTS } from "@/lib/auction/increments"
import { runScheduler } from "@/lib/auction/scheduler"
import { createEngineLot, placeBid, readLot, readLotEvents, runLotCommand } from "@/lib/auction/store"
import type { LotConfig } from "@/lib/auction/types"
import { WATCHDOG_ACTOR_ID } from "@/lib/auction/types"
import { createLotRow, createSaleFixture, createUser, dbNow, registerBidder, resetDatabase, TEST_DATABASE_URL, type SaleFixture } from "@/lib/auction/__tests__/pg-harness"
import { platformStatus, Watchdog, type WatchdogConfig } from "../watchdog"

const url = TEST_DATABASE_URL
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const CONFIG: WatchdogConfig = {
  outageMs: 800,
  slowDbMs: 60_000,
  slowChecks: 3,
  relayLagMs: 2_000,
  resumeAfterMs: 0,
  heartbeatTimeoutMs: 2_000,
}

/** Wraps a pool so every query and connect fails while `down` is true. */
function flaky(pool: Pool) {
  const state = { down: false }
  const fail = () => Promise.reject(new Error("connection refused (simulated)"))
  const proxy = new Proxy(pool, {
    get(target, prop, receiver) {
      if (prop === "query") return (...args: unknown[]) => (state.down ? fail() : (target.query as (...a: unknown[]) => unknown)(...args))
      if (prop === "connect") return () => (state.down ? fail() : target.connect())
      return Reflect.get(target, prop, receiver)
    },
  })
  return { pool: proxy as Pool, state }
}

describe.skipIf(!url)("platform watchdog (Postgres)", () => {
  let pool: Pool
  let fixture: SaleFixture

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 10 })
    await resetDatabase(pool)
    fixture = await createSaleFixture(pool)
  })
  afterAll(async () => {
    await pool?.end()
  })
  beforeEach(async () => {
    // Each test starts with no open lots, no incident and an empty outbox.
    await pool.query(`update engine_lots set state = jsonb_set(state, '{status}', '"closed"') where state->>'status' in ('open', 'paused', 'scheduled')`)
    await pool.query(`update platform_incidents set resolved_at = now() where resolved_at is null`)
    await pool.query(`update engine_outbox set published_at = now() where published_at is null`)
  })

  async function lot(opts: { opensInMs?: number; closesInMs: number; open?: boolean }) {
    const lotId = await createLotRow(pool, fixture)
    const now = await dbNow(pool)
    const config: LotConfig = {
      lotId,
      currency: "AUD",
      startCents: 1000_00,
      reserveCents: null,
      increments: DEFAULT_INCREMENTS,
      softCloseMs: 0,
      vendorId: fixture.vendorId,
    }
    const initial = await createEngineLot(pool, { config, opensAt: now + (opts.opensInMs ?? -1000), closesAt: now + opts.closesInMs, saleEventId: fixture.saleId })
    if (opts.open !== false) expect((await runLotCommand(pool, lotId, { type: "open" })).ok).toBe(true)
    return { lotId, initial }
  }

  it("after a database outage, pauses open lots from when it began and extends each close by the whole outage", async () => {
    const { pool: p, state } = flaky(pool)
    const watchdog = new Watchdog(p, CONFIG, { nodeId: "test-outage" })
    const long = await lot({ closesInMs: 60_000 })
    // Due to close during the outage: without the watchdog it would close with bidders locked out.
    const short = await lot({ closesInMs: 1_000 })
    const bidder = await registerBidder(pool, fixture.saleId)
    expect((await placeBid(pool, { lotId: long.lotId, bidderId: bidder, maxCents: 2000_00, idempotencyKey: crypto.randomUUID() })).ok).toBe(true)

    expect((await watchdog.tick()).db).toBe("up")
    const before = await readLot(pool, short.lotId)
    const outageStart = await dbNow(pool)

    state.down = true
    expect((await watchdog.tick()).db).toBe("down")
    await sleep(1_500)
    expect((await watchdog.tick()).db).toBe("down")
    state.down = false

    const recovered = await watchdog.tick()
    expect(recovered.faults).toEqual(["database_unavailable"])
    expect(recovered.incident?.reason).toBe("database_unavailable")
    expect(recovered.paused.sort()).toEqual([long.lotId, short.lotId].sort())
    expect(watchdog.incidentOpen).toBe(true)

    const paused = await readLot(pool, short.lotId)
    expect(paused.status).toBe("paused")
    expect(paused.pausedBy).toBe(WATCHDOG_ACTOR_ID)
    // Backdated to the last good heartbeat, i.e. before the outage began.
    expect(paused.pausedAt!).toBeLessThanOrEqual(outageStart)
    // The pause on the bid lot is never earlier than the accepted bid.
    const bidAt = (await readLotEvents(pool, long.lotId)).find((e) => e.event.type === "bid_accepted")!.event.at
    expect((await readLot(pool, long.lotId)).pausedAt!).toBeGreaterThanOrEqual(bidAt)

    // The scheduler must not close a paused lot, even though its close time has passed.
    expect((await runScheduler(pool)).closed).not.toContain(short.lotId)

    const healthy = await watchdog.tick()
    expect(healthy.resumed.sort()).toEqual([long.lotId, short.lotId].sort())
    expect(healthy.resolvedIncident).toBe(recovered.incident!.id)
    const after = await readLot(pool, short.lotId)
    expect(after.status).toBe("open")
    // The bidding time left when the outage began is given back in full.
    const leftAtOutage = before.closesAt - paused.pausedAt!
    expect(after.closesAt - (await dbNow(pool))).toBeGreaterThan(leftAtOutage - 500)

    // The log, with its backdated pause, still verifies and replays.
    const { rows } = await pool.query<{ initial_state: never }>(`select initial_state from engine_lots where lot_id = $1`, [short.lotId])
    const events = (await readLotEvents(pool, short.lotId)).map((e) => e.event)
    expect(verifyLog(rows[0].initial_state, events)).toEqual([])
    expect(replay(rows[0].initial_state, events)).toEqual(after)
  })

  it("a short blip is not an outage", async () => {
    const { pool: p, state } = flaky(pool)
    const watchdog = new Watchdog(p, CONFIG, { nodeId: "test-blip" })
    const { lotId } = await lot({ closesInMs: 60_000 })
    await watchdog.tick()
    state.down = true
    await watchdog.tick()
    state.down = false
    const t = await watchdog.tick()
    expect(t.faults).toEqual([])
    expect(t.paused).toEqual([])
    expect((await readLot(pool, lotId)).status).toBe("open")
  })

  it("pauses on delayed live updates, holds openings, and leaves an auctioneer's pause alone", async () => {
    const watchdog = new Watchdog(pool, CONFIG, { nodeId: "test-relay" })
    const open = await lot({ closesInMs: 60_000 })
    const byAuctioneer = await lot({ closesInMs: 60_000 })
    const admin = await createUser(pool, { role: "admin" })
    expect((await runLotCommand(pool, byAuctioneer.lotId, { type: "pause", actorId: admin, reason: "Vet query" })).ok).toBe(true)
    const due = await lot({ opensInMs: -500, closesInMs: 60_000, open: false })

    await pool.query(`insert into engine_outbox (topic, payload, created_at) values ('lot:x', '{}', now() - interval '1 minute')`)
    const t = await watchdog.tick()
    expect(t.faults).toEqual(["realtime_delayed"])
    expect(t.paused).toEqual([open.lotId])
    expect((await readLot(pool, open.lotId)).pausedAt).not.toBeNull()

    // While the incident is open the scheduler doesn't open due lots.
    expect((await runScheduler(pool, 100, { open: !watchdog.incidentOpen })).opened).toEqual([])
    expect((await readLot(pool, due.lotId)).status).toBe("scheduled")

    const status = await platformStatus(pool)
    expect(status.incident).toMatchObject({ reason: "realtime_delayed", lotsPaused: 1 })
    expect(status.workers.map((w) => w.nodeId)).toContain("test-relay")

    await pool.query(`update engine_outbox set published_at = now() where published_at is null`)
    const healthy = await watchdog.tick()
    expect(healthy.resumed).toEqual([open.lotId])
    expect((await readLot(pool, byAuctioneer.lotId)).status).toBe("paused")
    expect(watchdog.incidentOpen).toBe(false)
  })

  it("two workers share one incident", async () => {
    const a = new Watchdog(pool, CONFIG, { nodeId: "test-a" })
    const b = new Watchdog(pool, CONFIG, { nodeId: "test-b" })
    await lot({ closesInMs: 60_000 })
    await pool.query(`insert into engine_outbox (topic, payload, created_at) values ('lot:x', '{}', now() - interval '1 minute')`)
    const [ta, tb] = await Promise.all([a.tick(), b.tick()])
    expect(ta.incident?.id).toBe(tb.incident?.id)
    expect(ta.paused.length + tb.paused.length).toBe(1)
    const { rows } = await pool.query(`select count(*)::int as n from platform_incidents where resolved_at is null`)
    expect(rows[0].n).toBe(1)
  })
})
