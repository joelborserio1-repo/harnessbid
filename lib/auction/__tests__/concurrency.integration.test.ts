/**
 * Concurrency against a real Postgres (skipped without HARNESSBID_TEST_DATABASE_URL):
 * hundreds of simultaneous bids on one lot, and many lots bid on at once. After the
 * storm, every lot's log must verify, replay to the stored state, show prices that never
 * go down, and name exactly one leader: the highest maximum (earliest wins a tie).
 */
import { randomUUID } from "node:crypto"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { canonicalJson } from "../canonical"
import { replay, verifyLog } from "../engine"
import { verifyChain } from "../hash"
import { DEFAULT_INCREMENTS } from "../increments"
import { createEngineLot, placeBid, readLot, readLotEvents, runLotCommand, type CommandResult } from "../store"
import type { LotConfig, LotState } from "../types"
import { createLotRow, createSaleFixture, dbNow, registerBidder, resetDatabase, TEST_DATABASE_URL, type SaleFixture } from "./pg-harness"

const url = TEST_DATABASE_URL

// A fixed pseudo-random sequence so a failure can be reproduced.
function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
}

describe.skipIf(!url)("bidding under load (Postgres)", () => {
  let pool: Pool
  let f: SaleFixture

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 40 })
    await resetDatabase(pool)
    f = await createSaleFixture(pool)
  }, 30_000)
  afterAll(async () => {
    await pool?.end()
  })

  async function openLot() {
    const lotId = await createLotRow(pool, f)
    const now = await dbNow(pool)
    const config: LotConfig = { lotId, currency: "AUD", startCents: 1000_00, reserveCents: null, increments: DEFAULT_INCREMENTS, softCloseMs: 0, vendorId: f.vendorId }
    await createEngineLot(pool, { config, opensAt: now - 1000, closesAt: now + 3_600_000, saleEventId: f.saleId })
    expect((await runLotCommand(pool, lotId, { type: "open" })).ok).toBe(true)
    return lotId
  }

  /** Fires all bids at once; returns each result with its round-trip time. */
  async function storm(bids: { lotId: string; bidderId: string; maxCents: number }[]) {
    return Promise.all(
      bids.map(async (b) => {
        const started = performance.now()
        const result: CommandResult = await placeBid(pool, { ...b, idempotencyKey: randomUUID() })
        return { ...b, result, ms: performance.now() - started }
      }),
    )
  }

  async function checkLot(lotId: string, results: Awaited<ReturnType<typeof storm>>) {
    const { rows } = await pool.query<{ initial_state: LotState }>(`select initial_state from engine_lots where lot_id = $1`, [lotId])
    const log = await readLotEvents(pool, lotId)
    const events = log.map((r) => r.event)
    const stored = await readLot(pool, lotId)

    // No lost or duplicated commands: one result and one command row per request.
    const cmds = await pool.query(`select count(*)::int as n from bid_commands where lot_id = $1`, [lotId])
    expect(cmds.rows[0].n).toBe(results.length)
    // One event per attempt (accepted or rejected), in an unbroken sequence and hash chain.
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1))
    expect(verifyChain(lotId, log)).toBeNull()
    expect(verifyLog(rows[0].initial_state, events)).toEqual([])
    expect(canonicalJson(replay(rows[0].initial_state, events))).toBe(canonicalJson(stored))

    // Prices never go down.
    const accepted = events.filter((e) => e.type === "bid_accepted")
    for (let i = 1; i < accepted.length; i++) expect(accepted[i].priceCents).toBeGreaterThanOrEqual(accepted[i - 1].priceCents)

    // Every bid reported as accepted is in the log; every rejection is too.
    const okCount = results.filter((r) => r.result.ok).length
    expect(accepted.length).toBe(okCount)
    expect(events.filter((e) => e.type === "bid_rejected").length).toBe(results.length - okCount)

    // One leader: the highest accepted maximum, earliest on a tie.
    const top = Math.max(...accepted.map((e) => e.maxCents))
    const first = accepted.find((e) => e.maxCents === top)!
    expect(stored.leaderId).toBe(first.bidderId)
    expect(stored.leaderMaxCents).toBe(top)
    const leaders = results.filter((r) => r.result.lot.seq === stored.lastSeq && r.result.lot.youLead)
    expect(leaders.length).toBeLessThanOrEqual(1)
  }

  it("300 simultaneous bids on one lot", async () => {
    const lotId = await openLot()
    const bidders = await Promise.all(Array.from({ length: 60 }, () => registerBidder(pool, f.saleId)))
    const r = rng(7)
    const bids = Array.from({ length: 300 }, () => ({
      lotId,
      bidderId: bidders[Math.floor(r() * bidders.length)],
      maxCents: (1000 + Math.floor(r() * 9000)) * 100,
    }))
    const results = await storm(bids)
    await checkLot(lotId, results)

    const ms = results.map((x) => x.ms).sort((a, b) => a - b)
    const p95 = ms[Math.floor(ms.length * 0.95)]
    console.log(`one lot: ${results.length} bids, ${results.filter((x) => x.result.ok).length} accepted, p95 ${p95.toFixed(0)} ms`)
  }, 60_000)

  it("a bidding war: 15 rounds of 25 bidders racing for the same minimum", async () => {
    // Random maximums mostly lose to the first high bid (proxy bidding working as designed).
    // This is the contested case: everyone hits the exact same next-bid amount at once.
    const lotId = await openLot()
    const bidders = await Promise.all(Array.from({ length: 25 }, () => registerBidder(pool, f.saleId)))
    const all: Awaited<ReturnType<typeof storm>> = []
    for (let round = 0; round < 15; round++) {
      const price = (await readLot(pool, lotId)).priceCents
      // A$500 above the current price: always at or above the minimum next bid here.
      const next = price === null ? 1000_00 : price + 500_00
      const results = await storm(bidders.map((bidderId) => ({ lotId, bidderId, maxCents: next })))
      // Exactly one bidder takes each new price level, or none if the leader already held it.
      expect(results.filter((x) => x.result.ok).length).toBeLessThanOrEqual(2)
      all.push(...results)
    }
    await checkLot(lotId, all)
    const accepted = all.filter((x) => x.result.ok).length
    console.log(`bidding war: ${all.length} bids, ${accepted} accepted`)
    expect(accepted).toBeGreaterThanOrEqual(15)
  }, 60_000)

  it("20 lots bid on at once, 30 bids each", async () => {
    const lots = await Promise.all(Array.from({ length: 20 }, () => openLot()))
    const bidders = await Promise.all(Array.from({ length: 40 }, () => registerBidder(pool, f.saleId)))
    const r = rng(11)
    const bids = lots.flatMap((lotId) =>
      Array.from({ length: 30 }, () => ({ lotId, bidderId: bidders[Math.floor(r() * bidders.length)], maxCents: (1000 + Math.floor(r() * 9000)) * 100 })),
    )
    const results = await storm(bids)
    for (const lotId of lots) await checkLot(lotId, results.filter((x) => x.lotId === lotId))

    const ms = results.map((x) => x.ms).sort((a, b) => a - b)
    console.log(`20 lots: ${results.length} bids, p95 ${ms[Math.floor(ms.length * 0.95)].toFixed(0)} ms`)
  }, 60_000)
})
