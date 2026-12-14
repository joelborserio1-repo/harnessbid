/** Event-log audit against a real Postgres (skipped without HARNESSBID_TEST_DATABASE_URL). */
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { DEFAULT_INCREMENTS } from "@/lib/auction/increments"
import { createEngineLot, placeBid, runLotCommand } from "@/lib/auction/store"
import type { LotConfig } from "@/lib/auction/types"
import { createLotRow, createSaleFixture, dbNow, registerBidder, resetDatabase, TEST_DATABASE_URL, type SaleFixture } from "@/lib/auction/__tests__/pg-harness"
import { auditLots } from "../audit"

const url = TEST_DATABASE_URL
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe.skipIf(!url)("lot audit (Postgres)", () => {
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

  /** A lot with a bidding war (including a soft-close extension), then closed. */
  async function closedLot() {
    const lotId = await createLotRow(pool, fixture)
    const now = await dbNow(pool)
    const config: LotConfig = { lotId, currency: "AUD", startCents: 1000_00, reserveCents: 1500_00, increments: DEFAULT_INCREMENTS, softCloseMs: 300, vendorId: fixture.vendorId }
    await createEngineLot(pool, { config, opensAt: now - 1000, closesAt: now + 400, saleEventId: fixture.saleId })
    await runLotCommand(pool, lotId, { type: "open" })
    const [a, b] = [await registerBidder(pool, fixture.saleId), await registerBidder(pool, fixture.saleId)]
    for (const [bidder, max] of [[a, 1200_00], [b, 1800_00], [a, 2500_00]] as const) {
      await placeBid(pool, { lotId, bidderId: bidder, maxCents: max, idempotencyKey: crypto.randomUUID() })
    }
    let closed = false
    for (let i = 0; i < 40 && !closed; i++) {
      await sleep(100)
      closed = (await runLotCommand(pool, lotId, { type: "close" })).ok
    }
    expect(closed).toBe(true)
    return lotId
  }

  it("passes an honest lot, and only re-audits when its log grows", async () => {
    const lotId = await closedLot()
    const first = await auditLots(pool)
    expect(first.failed).toEqual([])
    expect(first.audited).toBeGreaterThanOrEqual(1)
    const { rows } = await pool.query(`select ok from lot_audits where lot_id = $1`, [lotId])
    expect(rows[0].ok).toBe(true)
    expect((await auditLots(pool)).audited).toBe(0)
  })

  it("catches a tampered result", async () => {
    const lotId = await closedLot()
    await pool.query(`update engine_lots set state = jsonb_set(state, '{priceCents}', '99900') where lot_id = $1`, [lotId])
    const r = await auditLots(pool)
    expect(r.failed.map((f) => f.lotId)).toEqual([lotId])
    expect(r.failed[0].problems.join(" ")).toMatch(/stored result/)
  })

  it("catches an edited event, even with the append-only guard switched off", async () => {
    const lotId = await closedLot()
    await pool.query(`alter table lot_events disable trigger user`)
    try {
      await pool.query(
        `update lot_events set payload = jsonb_set(payload, '{maxCents}', '100000000') where lot_id = $1 and type = 'bid_accepted' and seq = 2`,
        [lotId],
      )
    } finally {
      await pool.query(`alter table lot_events enable trigger user`)
    }
    const r = await auditLots(pool)
    expect(r.failed.map((f) => f.lotId)).toEqual([lotId])
    expect(r.failed[0].problems[0]).toMatch(/hash chain broken at seq 2/)
  })
})
