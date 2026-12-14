/**
 * Integration tests against a real Postgres. Skipped unless
 * HARNESSBID_TEST_DATABASE_URL points at a disposable database, e.g.
 *   createdb harnessbid_engine_test
 *   HARNESSBID_TEST_DATABASE_URL=postgres:///harnessbid_engine_test npm run test:engine
 * The test drops and recreates the engine tables in that database.
 */
import { randomUUID } from "node:crypto"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { replay, verifyLog } from "../engine"
import { verifyChain } from "../hash"
import { DEFAULT_INCREMENTS } from "../increments"
import { createEngineLot, placeBid, readLot, readLotEvents, runLotCommand } from "../store"
import type { LotConfig } from "../types"
import { IdempotencyConflictError } from "../store"
import { resetEngineSchema, TEST_DATABASE_URL } from "./pg-harness"

const url = TEST_DATABASE_URL

describe.skipIf(!url)("auction store (Postgres)", () => {
  let pool: Pool
  const saleId = randomUUID()
  const vendorId = randomUUID()

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 20 })
    await resetEngineSchema(pool)
  })

  afterAll(async () => {
    await pool?.end()
  })

  async function newLot(opts: { reserveCents?: number | null; openForMs?: number; softCloseMs?: number } = {}) {
    const lotId = randomUUID()
    const { rows } = await pool.query<{ now_ms: string }>(`select (extract(epoch from clock_timestamp())*1000)::bigint as now_ms`)
    const now = Number(rows[0].now_ms)
    const config: LotConfig = {
      lotId,
      currency: "AUD",
      startCents: 1000_00,
      reserveCents: opts.reserveCents ?? null,
      increments: DEFAULT_INCREMENTS,
      softCloseMs: opts.softCloseMs ?? 120_000,
      vendorId,
    }
    const initial = await createEngineLot(pool, { config, opensAt: now - 1000, closesAt: now + (opts.openForMs ?? 600_000), saleEventId: saleId })
    const opened = await runLotCommand(pool, lotId, { type: "open" })
    expect(opened.ok).toBe(true)
    return { lotId, initial }
  }

  async function registerBidder(limitCents = 10_000_000_00, status = "approved") {
    const id = randomUUID()
    await pool.query(
      `insert into public.sale_registrations (sale_event_id, profile_id, status, limit_cents) values ($1, $2, $3, $4)`,
      [saleId, id, status, limitCents],
    )
    return id
  }

  it("accepts an approved bid and rejects an unregistered bidder, logging both", async () => {
    const { lotId } = await newLot()
    const a = await registerBidder()
    const ok = await placeBid(pool, { lotId, bidderId: a, maxCents: 5000_00, idempotencyKey: randomUUID() })
    expect(ok).toMatchObject({ ok: true, lot: { priceCents: 1000_00, youLead: true } })
    const stranger = await placeBid(pool, { lotId, bidderId: randomUUID(), maxCents: 6000_00, idempotencyKey: randomUUID() })
    expect(stranger).toMatchObject({ ok: false, reason: "not_approved" })
    const events = await readLotEvents(pool, lotId)
    expect(events.map((e) => e.event.type)).toEqual(["lot_opened", "bid_accepted", "bid_rejected"])
  })

  it("is idempotent: retrying with the same key never places a second bid", async () => {
    const { lotId } = await newLot()
    const a = await registerBidder()
    const key = randomUUID()
    const first = await placeBid(pool, { lotId, bidderId: a, maxCents: 5000_00, idempotencyKey: key })
    const retry = await placeBid(pool, { lotId, bidderId: a, maxCents: 5000_00, idempotencyKey: key })
    expect(retry.duplicate).toBe(true)
    expect(retry.lot.seq).toBe(first.lot.seq)
    expect((await readLot(pool, lotId)).bidCount).toBe(1)
  })

  it("refuses to replay an idempotency key for a different bidder or amount", async () => {
    const { lotId } = await newLot()
    const a = await registerBidder()
    const b = await registerBidder()
    const key = randomUUID()
    await placeBid(pool, { lotId, bidderId: a, maxCents: 5000_00, idempotencyKey: key })
    await expect(placeBid(pool, { lotId, bidderId: b, maxCents: 5000_00, idempotencyKey: key })).rejects.toBeInstanceOf(
      IdempotencyConflictError,
    )
    await expect(placeBid(pool, { lotId, bidderId: a, maxCents: 6000_00, idempotencyKey: key })).rejects.toBeInstanceOf(
      IdempotencyConflictError,
    )
  })

  it("serialises 60 simultaneous bids: contiguous log, intact hash chain, replayable result", async () => {
    const { lotId, initial } = await newLot({ reserveCents: 20_000_00 })
    const bidders = await Promise.all(Array.from({ length: 12 }, () => registerBidder()))
    const amounts = Array.from({ length: 60 }, (_, i) => (2000 + ((i * 7919) % 40_000)) * 100)
    const results = await Promise.all(
      amounts.map((maxCents, i) =>
        placeBid(pool, { lotId, bidderId: bidders[i % bidders.length], maxCents, idempotencyKey: randomUUID() }),
      ),
    )
    expect(results.length).toBe(60)

    const rows = await readLotEvents(pool, lotId)
    const events = rows.map((r) => r.event)
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1))
    expect(verifyChain(lotId, rows)).toBeNull()
    expect(verifyLog(initial, events)).toEqual([])
    const stored = await readLot(pool, lotId)
    expect(replay(initial, events)).toEqual(stored)

    // The winner holds the highest accepted maximum.
    const accepted = events.filter((e) => e.type === "bid_accepted")
    const topMax = Math.max(...accepted.map((e) => (e.type === "bid_accepted" ? e.maxCents : 0)))
    expect(stored.leaderMaxCents).toBe(topMax)
  })

  it("blocks updates and deletes on the event log", async () => {
    const { lotId } = await newLot()
    await expect(pool.query(`update public.lot_events set payload = '{}' where lot_id = $1`, [lotId])).rejects.toThrow(/append-only/)
    await expect(pool.query(`delete from public.lot_events where lot_id = $1`, [lotId])).rejects.toThrow(/append-only/)
  })

  it("rejects bids after the close and closes with the right outcome", async () => {
    const { lotId } = await newLot({ reserveCents: 3000_00, openForMs: 1500, softCloseMs: 0 })
    const a = await registerBidder()
    expect((await runLotCommand(pool, lotId, { type: "close" })).ok).toBe(false) // too early
    await placeBid(pool, { lotId, bidderId: a, maxCents: 4000_00, idempotencyKey: randomUUID() })
    await new Promise((r) => setTimeout(r, 1700))
    const late = await placeBid(pool, { lotId, bidderId: a, maxCents: 5000_00, idempotencyKey: randomUUID() })
    expect(late).toMatchObject({ ok: false, reason: "lot_closed" })
    const closed = await runLotCommand(pool, lotId, { type: "close" })
    expect(closed).toMatchObject({ ok: true, lot: { status: "closed", outcome: "sold", priceCents: 3000_00 } })
  })
})
