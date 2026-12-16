import { randomUUID } from "node:crypto"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { DEFAULT_INCREMENTS } from "../auction/increments"
import { createEngineLot, pauseLot, placeBid, readLot, runLotCommand } from "../auction/store"
import { WATCHDOG_ACTOR_ID } from "../auction/types"
import { createLotRow, createSaleFixture, createUser, dbNow, registerBidder, resetDatabase, TEST_DATABASE_URL, type SaleFixture } from "../auction/__tests__/pg-harness"
import {
  adminExtend,
  adminPause,
  adminResume,
  announce,
  auditEntries,
  cancelApproval,
  ControlRoomError,
  controlRoom,
  currentAnnouncement,
  decideApproval,
  listApprovals,
  pauseSale,
  requestBidVoid,
  requestLotVoid,
  resumeSale,
} from "../control-room"
import { bidHistory } from "../lot-viewer"
import { listNotifications } from "../notify/inbox"
import { processLotEvents } from "../notify/lot-notifier"
import { auditLot } from "../ops/audit"
import { openSettlements, salesFor } from "../settlements"

const MIN = 60_000

describe.skipIf(!TEST_DATABASE_URL)("live control room and two-person approvals (Postgres)", () => {
  let pool: Pool
  let f: SaleFixture
  let alex: { id: string; name: string }
  let sam: { id: string; name: string }
  let kim: { id: string; name: string }

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL })
    await resetDatabase(pool)
    f = await createSaleFixture(pool)
    await pool.query(`update sale_events set status = 'live' where id = $1`, [f.saleId])
    alex = { id: await createUser(pool, { role: "admin", name: "Alex Admin" }), name: "Alex Admin" }
    sam = { id: await createUser(pool, { role: "admin", name: "Sam Second" }), name: "Sam Second" }
    kim = { id: await createUser(pool, { role: "admin", name: "Kim Third" }), name: "Kim Third" }
  })

  afterAll(async () => {
    await pool?.end()
  })

  async function openLot(reserveCents: number | null = null, closesInMs = 30 * MIN) {
    const lotId = await createLotRow(pool, f, 1000_00, reserveCents)
    const now = await dbNow(pool)
    await createEngineLot(pool, {
      config: { lotId, currency: "AUD", startCents: 1000_00, reserveCents, increments: DEFAULT_INCREMENTS, softCloseMs: 0, vendorId: f.vendorId },
      opensAt: now - 1000,
      closesAt: now + closesInMs,
      saleEventId: f.saleId,
    })
    expect((await runLotCommand(pool, lotId, { type: "open" })).ok).toBe(true)
    return lotId
  }

  /** Closes a lot opened with a short close for real (no state edits), so its log audits. */
  async function closeForReal(lotId: string) {
    const { closesAt } = await readLot(pool, lotId)
    const wait = closesAt - (await dbNow(pool)) + 50
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    expect((await runLotCommand(pool, lotId, { type: "close" })).ok).toBe(true)
  }

  const bid = async (lotId: string, bidderId: string, dollars: number) => {
    const r = await placeBid(pool, { lotId, bidderId, maxCents: dollars * 100, idempotencyKey: randomUUID() })
    expect(r.ok).toBe(true)
    return r
  }

  async function lastSeq(lotId: string) {
    return (await readLot(pool, lotId)).lastSeq
  }

  async function closeNow(lotId: string) {
    await pool.query(`update engine_lots set state = jsonb_set(state, '{closesAt}', to_jsonb((extract(epoch from now()) * 1000)::bigint - 1000)) where lot_id = $1`, [lotId])
    expect((await runLotCommand(pool, lotId, { type: "close" })).ok).toBe(true)
  }

  const actions = async (targetId: string) => (await auditEntries(pool, { target: targetId })).map((e) => e.action).reverse()

  it("pauses, extends and resumes a lot, each with a reason in the audit log", async () => {
    const lotId = await openLot()
    const before = await readLot(pool, lotId)
    await expect(adminPause(pool, alex, lotId, "no")).rejects.toThrow(ControlRoomError)
    await adminPause(pool, alex, lotId, "Vet query from a bidder")
    await adminExtend(pool, alex, lotId, 5, "Give bidders time to read the vet report")
    await adminResume(pool, alex, lotId, "Vet report confirmed")
    const after = await readLot(pool, lotId)
    expect(after.status).toBe("open")
    expect(after.closesAt).toBeGreaterThanOrEqual(before.closesAt + 5 * MIN)
    expect(await actions(lotId)).toEqual(["lot.pause", "lot.extend", "lot.resume"])
    await expect(adminExtend(pool, alex, lotId, 0, "Nothing at all")).rejects.toThrow("1 minute to 24 hours")
    expect((await auditLot(pool, lotId)).problems).toEqual([])
  })

  it("pauses the whole sale and resumes only staff-paused lots, leaving watchdog pauses alone", async () => {
    const a = await openLot()
    const b = await openLot()
    const watchdogPaused = await openLot()
    await pauseLot(pool, watchdogPaused, { actorId: WATCHDOG_ACTOR_ID, reason: "database_slow" })
    const paused = await pauseSale(pool, alex, f.saleId, "Venue video feed down")
    expect(paused).toBeGreaterThanOrEqual(2)
    expect((await readLot(pool, a)).status).toBe("paused")
    await resumeSale(pool, alex, f.saleId, "Feed restored")
    expect((await readLot(pool, a)).status).toBe("open")
    expect((await readLot(pool, b)).status).toBe("open")
    expect((await readLot(pool, watchdogPaused)).status).toBe("paused")
    expect(await actions(f.saleId)).toEqual(expect.arrayContaining(["sale.pause_all", "sale.resume_all"]))
    await runLotCommand(pool, watchdogPaused, { type: "resume", actorId: WATCHDOG_ACTOR_ID, reason: "ok" })
  })

  it("retracts a bid only after a different admin approves, and the log still audits", async () => {
    const lotId = await openLot(null, 4000)
    const amy = await registerBidder(pool, f.saleId)
    const ben = await registerBidder(pool, f.saleId)
    await bid(lotId, amy, 2000)
    await bid(lotId, ben, 50_000) // meant 5,000
    const fatSeq = await lastSeq(lotId)
    expect((await readLot(pool, lotId)).leaderId).toBe(ben)

    const id = await requestBidVoid(pool, alex, lotId, fatSeq, "Bidder phoned: typed 50,000 instead of 5,000")
    await expect(requestBidVoid(pool, sam, lotId, fatSeq, "Same bid again please")).rejects.toThrow("already an open request")
    // Nothing changes until it's approved.
    expect((await readLot(pool, lotId)).leaderId).toBe(ben)
    await expect(decideApproval(pool, alex, id, "approve")).rejects.toThrow("different admin")
    // The database refuses self-approval too.
    await expect(pool.query(`update admin_approvals set status = 'approved', decided_by = requested_by where id = $1`, [id])).rejects.toThrow()

    const [pending] = await listApprovals(pool, { pendingOnly: true, saleId: f.saleId })
    expect(pending).toMatchObject({ id, kind: "void_bid", bidSeq: fatSeq, status: "pending" })
    // The second admin was told.
    expect((await listNotifications(pool, sam.id)).map((n) => n.kind)).toContain("approval_needed")

    const r = await decideApproval(pool, sam, id, "approve", "Confirmed with the bidder by phone")
    expect(r.status).toBe("approved")
    const lot = await readLot(pool, lotId)
    expect(lot.leaderId).toBe(amy)
    expect(lot.priceCents).toBe(1000_00)
    expect(lot.bidCount).toBe(1)

    const [ev] = (await pool.query(`select actor_id, payload from lot_events where lot_id = $1 and type = 'bid_voided'`, [lotId])).rows
    expect(ev.actor_id).toBe(alex.id)
    expect(ev.payload).toMatchObject({ approverId: sam.id, voidedSeq: fatSeq, bidderId: ben })
    expect(await actions(lotId)).toEqual(["approval.request.void_bid", "bid.void"])

    // Public history drops the retracted bid and shows the corrected price.
    const history = await bidHistory(pool, lotId, null)
    expect(history.some((h) => h.seq === fatSeq)).toBe(false)
    expect(history[0].priceCents).toBe(1000_00)

    // Ben is told, Amy hears she leads again.
    await processLotEvents(pool, { settleMs: 0 })
    expect((await listNotifications(pool, ben)).map((n) => n.kind)).toContain("bid_voided")
    expect((await listNotifications(pool, amy)).map((n) => n.kind)).toContain("lead_after_void")

    // Can't be retracted twice; and the lot still closes and audits cleanly.
    await expect(requestBidVoid(pool, alex, lotId, fatSeq, "Again for some reason")).rejects.toThrow("isn't standing")
    await closeForReal(lotId)
    expect((await auditLot(pool, lotId)).problems).toEqual([])
  })

  it("only one of two simultaneous approvals runs", async () => {
    const lotId = await openLot()
    const amy = await registerBidder(pool, f.saleId)
    await bid(lotId, amy, 3000)
    const id = await requestBidVoid(pool, alex, lotId, await lastSeq(lotId), "Duplicate account bidding")
    const results = await Promise.allSettled([decideApproval(pool, sam, id, "approve"), decideApproval(pool, kim, id, "approve")])
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    const n = await pool.query(`select count(*)::int as n from lot_events where lot_id = $1 and type = 'bid_voided'`, [lotId])
    expect(n.rows[0].n).toBe(1)
  })

  it("rejecting needs a note; only the requester can cancel; lapsed requests can't be approved", async () => {
    const lotId = await openLot()
    const amy = await registerBidder(pool, f.saleId)
    await bid(lotId, amy, 3000)
    const seq = await lastSeq(lotId)

    const a = await requestBidVoid(pool, alex, lotId, seq, "Suspected shill bidding")
    await expect(decideApproval(pool, sam, a, "reject")).rejects.toThrow("why")
    expect((await decideApproval(pool, sam, a, "reject", "Bidder is genuine, checked ID")).status).toBe("rejected")

    const b = await requestBidVoid(pool, alex, lotId, seq, "Suspected shill bidding, again")
    await expect(cancelApproval(pool, sam, b)).rejects.toThrow("Only the admin who asked")
    await cancelApproval(pool, alex, b)

    const c = await requestBidVoid(pool, alex, lotId, seq, "Third time with new evidence")
    await pool.query(`update admin_approvals set expires_at = now() - interval '1 second' where id = $1`, [c])
    await expect(decideApproval(pool, sam, c, "approve")).rejects.toThrow("already cancelled")
    expect((await readLot(pool, lotId)).bidCount).toBe(1)
  })

  it("voids a sold lot after the close and cancels its settlement", async () => {
    const lotId = await openLot(null, 1500)
    const buyer = await registerBidder(pool, f.saleId)
    await bid(lotId, buyer, 2000)
    await closeForReal(lotId)
    while ((await openSettlements(pool, { settleMs: 0 })) > 0) {
      // drain
    }
    expect((await salesFor(pool, f.vendorId)).find((s) => s.lotId === lotId)?.status).toBe("awaiting_payment")

    const id = await requestLotVoid(pool, alex, lotId, "Vendor didn't own the horse")
    expect((await decideApproval(pool, sam, id, "approve")).status).toBe("approved")
    expect((await readLot(pool, lotId))).toMatchObject({ status: "withdrawn", outcome: null })
    expect((await pool.query(`select status, withdrawn_reason from lots where id = $1`, [lotId])).rows[0]).toMatchObject({ status: "withdrawn" })
    expect((await salesFor(pool, f.vendorId)).find((s) => s.lotId === lotId)?.status).toBe("cancelled")
    await processLotEvents(pool, { settleMs: 0 })
    expect((await listNotifications(pool, buyer)).map((n) => n.kind)).toContain("lot_voided")
    expect((await auditLot(pool, lotId)).problems).toEqual([])
  })

  it("won't void a lot the vendor has confirmed paid, or a lot that hasn't opened", async () => {
    const lotId = await openLot()
    const buyer = await registerBidder(pool, f.saleId)
    await bid(lotId, buyer, 2000)
    await closeNow(lotId)
    while ((await openSettlements(pool, { settleMs: 0 })) > 0) {
      // drain
    }
    await pool.query(`update settlements set status = 'paid' where lot_id = $1`, [lotId])
    await expect(requestLotVoid(pool, alex, lotId, "Changed our minds")).rejects.toThrow("dispute")

    const scheduled = await createLotRow(pool, f)
    const now = await dbNow(pool)
    await createEngineLot(pool, {
      config: { lotId: scheduled, currency: "AUD", startCents: 1000_00, reserveCents: null, increments: DEFAULT_INCREMENTS, softCloseMs: 0, vendorId: f.vendorId },
      opensAt: now + 60 * MIN,
      closesAt: now + 90 * MIN,
      saleEventId: f.saleId,
    })
    await expect(requestLotVoid(pool, alex, scheduled, "Horse went lame")).rejects.toThrow("withdraw it instead")
  })

  it("opens no settlement for a lot voided straight after closing", async () => {
    const lotId = await openLot()
    const buyer = await registerBidder(pool, f.saleId)
    await bid(lotId, buyer, 2000)
    await closeNow(lotId)
    const id = await requestLotVoid(pool, alex, lotId, "Wrong horse catalogued")
    await decideApproval(pool, sam, id, "approve")
    while ((await openSettlements(pool, { settleMs: 0 })) > 0) {
      // drain
    }
    expect((await salesFor(pool, f.vendorId)).some((s) => s.lotId === lotId)).toBe(false)
  })

  it("messages every bidder: lot-screen banner via the outbox, in-app notification, audit entry", async () => {
    const lotId = await openLot()
    const bidderId = await registerBidder(pool, f.saleId)
    const pendingBidder = await registerBidder(pool, f.saleId, { status: "pending" })
    const sent = await announce(pool, alex, f.saleId, "Lot 3 is paused while we check the vet report.")
    expect(sent.lots).toBeGreaterThanOrEqual(1)
    const { rows } = await pool.query(`select payload from engine_outbox where topic = $1 and payload ? 'announcement'`, [`lot:${lotId}`])
    expect(rows[0].payload.announcement.body).toBe("Lot 3 is paused while we check the vet report.")
    expect(rows[0].payload.seq).toBe(await lastSeq(lotId))
    expect((await listNotifications(pool, bidderId)).map((n) => n.kind)).toContain("sale_message")
    expect((await listNotifications(pool, pendingBidder)).map((n) => n.kind)).not.toContain("sale_message")
    expect((await currentAnnouncement(pool, lotId))?.body).toBe("Lot 3 is paused while we check the vet report.")
    expect(await actions(f.saleId)).toContain("sale.message")
    await expect(announce(pool, alex, f.saleId, "x".repeat(281))).rejects.toThrow("280")
  })

  it("loads the control room with leaders, bids and pending approvals", async () => {
    const lotId = await openLot()
    const amy = await registerBidder(pool, f.saleId)
    await bid(lotId, amy, 2500)
    await requestLotVoid(pool, alex, lotId, "Checking the microchip")
    const room = await controlRoom(pool, f.saleId)
    const lot = room!.lots.find((l) => l.id === lotId)!
    expect(lot.leader?.name).toBe("Test User")
    expect(lot.bids[0]).toMatchObject({ voided: false, priceCents: 1000_00 })
    expect(room!.approvals.some((a) => a.lotId === lotId && a.status === "pending")).toBe(true)
  })
})
