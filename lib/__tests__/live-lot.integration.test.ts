import { randomUUID } from "node:crypto"
import { Client, Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { LOT_UPDATES_CHANNEL } from "../auction/relay"
import { DEFAULT_INCREMENTS } from "../auction/increments"
import { createEngineLot, placeBid, runLotCommand } from "../auction/store"
import {
  createLotRow,
  createSaleFixture,
  createUser,
  dbNow,
  registerBidder,
  resetDatabase,
  TEST_DATABASE_URL,
  type SaleFixture,
} from "../auction/__tests__/pg-harness"
import { bidHistory, lotViewer } from "../lot-viewer"
import { getPreferences, listNotifications, markRead, setPreferences, unreadCount } from "../notify/inbox"
import { processLotEvents, sendClosingSoonAlerts } from "../notify/lot-notifier"
import { RealtimeHub } from "../realtime/hub"
import { setWatching, WatchlistError } from "../watchlist"

const MIN = 60_000

describe.skipIf(!TEST_DATABASE_URL)("live lot screen, watchlist and alerts (Postgres)", () => {
  let pool: Pool
  let f: SaleFixture

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL })
    await resetDatabase(pool)
    f = await createSaleFixture(pool)
    await pool.query(`update sale_events set status = 'live' where id = $1`, [f.saleId])
  })

  afterAll(async () => {
    await pool?.end()
  })

  async function openLot(startCents = 1000_00, reserveCents: number | null = null) {
    const lotId = await createLotRow(pool, f, startCents, reserveCents)
    const now = await dbNow(pool)
    await createEngineLot(pool, {
      config: { lotId, currency: "AUD", startCents, reserveCents, increments: DEFAULT_INCREMENTS, softCloseMs: 2 * MIN, vendorId: f.vendorId },
      opensAt: now - 1000,
      closesAt: now + 10 * MIN,
      saleEventId: f.saleId,
    })
    expect((await runLotCommand(pool, lotId, { type: "open" })).ok).toBe(true)
    return lotId
  }

  const bid = (lotId: string, bidderId: string, dollars: number) =>
    placeBid(pool, { lotId, bidderId, maxCents: dollars * 100, idempotencyKey: randomUUID() })

  async function closeNow(lotId: string) {
    await pool.query(`update engine_lots set state = jsonb_set(state, '{closesAt}', to_jsonb((extract(epoch from now()) * 1000)::bigint - 1000)) where lot_id = $1`, [lotId])
    expect((await runLotCommand(pool, lotId, { type: "close" })).ok).toBe(true)
  }

  const drain = async () => {
    while ((await processLotEvents(pool, { settleMs: 0 })) > 0) {
      // keep going
    }
  }

  const kinds = async (userId: string) => (await listNotifications(pool, userId)).map((n) => n.kind)

  it("watches only lots that are still on offer", async () => {
    const lot = await openLot()
    const user = await createUser(pool)
    expect(await setWatching(pool, user, lot, true)).toBe(true)
    expect(await setWatching(pool, user, lot, true)).toBe(true) // idempotent
    expect(await setWatching(pool, user, lot, false)).toBe(false)
    await pool.query(`update lots set status = 'withdrawn' where id = $1`, [lot])
    await expect(setWatching(pool, user, lot, true)).rejects.toBeInstanceOf(WatchlistError)
  })

  it("tells the viewer their own position and keeps maximums out of the public history", async () => {
    const lot = await openLot()
    const a = await registerBidder(pool, f.saleId)
    const b = await registerBidder(pool, f.saleId)
    await pool.query(`update sale_registrations set paddle_number = 7 where user_id = $1`, [b])
    await bid(lot, a, 2000)
    await bid(lot, b, 3000)

    const va = await lotViewer(pool, lot, { id: a, twoFactorEnabled: true })
    expect(va).toMatchObject({ signedIn: true, yourMaxCents: 2000_00, youLead: false, registration: { status: "approved" } })
    const vb = await lotViewer(pool, lot, { id: b, twoFactorEnabled: true })
    expect(vb).toMatchObject({ yourMaxCents: 3000_00, youLead: true, isVendor: false })
    const vendor = await lotViewer(pool, lot, { id: f.vendorId, twoFactorEnabled: true })
    expect(vendor).toMatchObject({ isVendor: true, yourMaxCents: null, registration: null })
    expect(await lotViewer(pool, lot, null)).toMatchObject({ signedIn: false })

    const history = await bidHistory(pool, lot, a)
    expect(history[0]).toMatchObject({ paddle: 7, you: false })
    expect(history[0].priceCents).toBeLessThan(3000_00) // the price, never b's maximum
    expect(history.at(-1)).toMatchObject({ you: true, priceCents: 1000_00 })
    expect(JSON.stringify(history)).not.toContain(b)
  })

  it("alerts the outbid bidder, emails once per bidding war, and tells everyone the result", async () => {
    const lot = await openLot(1000_00, 5000_00)
    const a = await registerBidder(pool, f.saleId)
    const b = await registerBidder(pool, f.saleId)
    const watcher = await createUser(pool)
    await setWatching(pool, watcher, lot, true)
    await drain() // clears earlier tests' events

    await bid(lot, a, 2000)
    await bid(lot, b, 2500) // a outbid
    await bid(lot, a, 3000) // b outbid
    await bid(lot, b, 4000) // a outbid again
    await drain()
    expect(await kinds(a)).toEqual(["outbid", "outbid"])
    expect(await kinds(b)).toEqual(["outbid"])
    // a's second outbid alert is in-app only: the first is still unread.
    const emails = await pool.query(`select to_address from email_outbox where subject like 'You''ve been outbid%'`)
    expect(emails.rows.filter((r) => r.to_address === `${a}@example.test`)).toHaveLength(1)

    await drain() // running again sends nothing new
    expect(await kinds(a)).toHaveLength(2)

    await closeNow(lot)
    await drain()
    expect((await kinds(b))[0]).toBe("lot_passed_in") // highest, but below the A$5,000 reserve
    expect((await kinds(a))[0]).toBe("lot_lost")
    expect((await kinds(f.vendorId))[0]).toBe("vendor_passed_in")
    expect(await kinds(watcher)).toEqual(["lot_closed", "lot_opened"]) // newest first
  })

  it("congratulates the winner and tells the vendor the price", async () => {
    const lot = await openLot(1000_00, null)
    const a = await registerBidder(pool, f.saleId)
    await bid(lot, a, 1500)
    await closeNow(lot)
    await drain()
    const won = (await listNotifications(pool, a))[0]
    expect(won.kind).toBe("lot_won")
    expect(won.title).toMatch(/You won Lot \d+/)
    expect(won.link).toBe(`/auctions/${lot}`)
    expect((await listNotifications(pool, f.vendorId))[0].title).toMatch(/sold for A\$1,000/)
  })

  it("sends one closing-soon alert per watcher and honours the email preference", async () => {
    const lot = await openLot()
    const keen = await createUser(pool)
    const quiet = await createUser(pool)
    await setPreferences(pool, quiet, { email: false })
    expect(await getPreferences(pool, quiet)).toMatchObject({ email: false })
    await setWatching(pool, keen, lot, true)
    await setWatching(pool, quiet, lot, true)

    const now = await dbNow(pool)
    expect(await sendClosingSoonAlerts(pool, now - 60 * MIN)).toBe(0) // not yet within 15 minutes
    expect(await sendClosingSoonAlerts(pool, now)).toBe(2)
    expect(await sendClosingSoonAlerts(pool, now)).toBe(0)

    const mail = await pool.query(`select to_address from email_outbox where subject like '%closes in%'`)
    const to = mail.rows.map((r) => r.to_address)
    expect(to).toContain(`${keen}@example.test`)
    expect(to).not.toContain(`${quiet}@example.test`)

    expect(await unreadCount(pool, keen)).toBe(1)
    const [n] = await listNotifications(pool, keen)
    await markRead(pool, keen, n.id)
    expect(await unreadCount(pool, keen)).toBe(0)
  })

  it("hub delivers lot updates to subscribers of that lot only", async () => {
    const hub = new RealtimeHub(TEST_DATABASE_URL!)
    const got: unknown[] = []
    const other: unknown[] = []
    const off = hub.subscribe("lot:aaa", (m) => got.push(m))
    hub.subscribe("lot:bbb", (m) => other.push(m))
    await hub.ready()
    const c = new Client({ connectionString: TEST_DATABASE_URL })
    await c.connect()
    await c.query(`select pg_notify($1, $2)`, [LOT_UPDATES_CHANNEL, JSON.stringify({ topic: "lot:aaa", payload: { seq: 1 } })])
    await new Promise((r) => setTimeout(r, 200))
    expect(got).toEqual([{ kind: "update", payload: { seq: 1 } }])
    expect(other).toEqual([])
    off()
    await c.query(`select pg_notify($1, $2)`, [LOT_UPDATES_CHANNEL, JSON.stringify({ topic: "lot:aaa", payload: { seq: 2 } })])
    await new Promise((r) => setTimeout(r, 200))
    expect(got).toHaveLength(1)
    await c.end()
    await hub.close()
  })
})
