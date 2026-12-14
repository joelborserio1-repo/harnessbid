import { randomUUID } from "node:crypto"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { DEFAULT_INCREMENTS } from "../auction/increments"
import { createEngineLot, placeBid, runLotCommand } from "../auction/store"
import { createLotRow, createSaleFixture, dbNow, registerBidder, resetDatabase, TEST_DATABASE_URL, type SaleFixture } from "../auction/__tests__/pg-harness"
import { listNotifications } from "../notify/inbox"
import { RegistrationError, requestRegistration } from "../registrations"
import {
  applyDuePaymentDetails,
  buyerReportsPaid,
  cancelPendingPaymentDetails,
  liftSuspension,
  openSettlements,
  paymentDetailsState,
  purchasesFor,
  salesFor,
  savePaymentDetails,
  sendOverdueNotices,
  SettlementError,
  vendorConfirmsPaid,
  vendorDetailsForBuyer,
  vendorReportsDefault,
} from "../settlements"

const MIN = 60_000

describe.skipIf(!TEST_DATABASE_URL)("settlement, facilitator model (Postgres)", () => {
  let pool: Pool
  let f: SaleFixture

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL })
    await resetDatabase(pool)
    f = await createSaleFixture(pool)
    await pool.query(`update sale_events set status = 'live' where id = $1`, [f.saleId])
    await savePaymentDetails(pool, f.vendorId, { accountName: "Test Stud Pty Ltd", bsb: "062-000", accountNumber: "12345678" })
  })

  afterAll(async () => {
    await pool?.end()
  })

  /** A lot that closes sold to `buyer` at `dollars` (or passed in when reserve isn't met). */
  async function soldLot(buyer: string, dollars: number, reserveCents: number | null = null) {
    const lotId = await createLotRow(pool, f, 1000_00, reserveCents)
    const now = await dbNow(pool)
    await createEngineLot(pool, {
      config: { lotId, currency: "AUD", startCents: 1000_00, reserveCents, increments: DEFAULT_INCREMENTS, softCloseMs: 0, vendorId: f.vendorId },
      opensAt: now - 1000,
      closesAt: now + 10 * MIN,
      saleEventId: f.saleId,
    })
    expect((await runLotCommand(pool, lotId, { type: "open" })).ok).toBe(true)
    // A single bidder pays the opening price, so open at the target price.
    await pool.query(`update engine_lots set state = jsonb_set(state, '{config,startCents}', to_jsonb($2::bigint)) where lot_id = $1`, [lotId, dollars * 100])
    expect((await placeBid(pool, { lotId, bidderId: buyer, maxCents: dollars * 100, idempotencyKey: randomUUID() })).ok).toBe(true)
    await pool.query(`update engine_lots set state = jsonb_set(state, '{closesAt}', to_jsonb((extract(epoch from now()) * 1000)::bigint - 1000)) where lot_id = $1`, [lotId])
    expect((await runLotCommand(pool, lotId, { type: "close" })).ok).toBe(true)
    while ((await openSettlements(pool, { settleMs: 0 })) > 0) {
      // drain
    }
    return lotId
  }

  const kinds = async (userId: string) => (await listNotifications(pool, userId)).map((n) => n.kind)

  it("opens a settlement with the tiered fee and tells both sides, without emailing bank details", async () => {
    const buyer = await registerBidder(pool, f.saleId)
    const lot = await soldLot(buyer, 15_000)
    const [p] = await purchasesFor(pool, buyer)
    expect(p).toMatchObject({ lotId: lot, priceCents: 15_000_00, successFeeCents: 395_00, status: "awaiting_payment", feeStatus: "due" })
    expect(new Date(p.dueAt).getTime()).toBeGreaterThan(Date.now() + 24 * 3_600_000)
    expect(await kinds(buyer)).toContain("settlement_buyer")
    expect(await kinds(f.vendorId)).toContain("settlement_vendor")
    const { rows: emails } = await pool.query<{ text_body: string }>(`select * from email_outbox`)
    expect(JSON.stringify(emails)).not.toContain("12345678")
    // Running again opens nothing twice.
    expect(await openSettlements(pool, { settleMs: 0 })).toBe(0)
    expect((await salesFor(pool, f.vendorId)).filter((s) => s.lotId === lot)).toHaveLength(1)
  })

  it("opens nothing for a passed-in lot", async () => {
    const buyer = await registerBidder(pool, f.saleId)
    const lot = await soldLot(buyer, 2_000, 50_000_00)
    expect((await salesFor(pool, f.vendorId)).some((s) => s.lotId === lot)).toBe(false)
  })

  it("shows the vendor's details only to the winning buyer, then runs buyer paid -> vendor confirms", async () => {
    const buyer = await registerBidder(pool, f.saleId)
    const other = await registerBidder(pool, f.saleId)
    const lot = await soldLot(buyer, 4_000)
    expect(await vendorDetailsForBuyer(pool, other, lot)).toBeNull()
    expect(await vendorDetailsForBuyer(pool, buyer, lot)).toMatchObject({ bsb: "062000", accountNumber: "12345678", changedRecently: false })

    await expect(buyerReportsPaid(pool, other, lot)).rejects.toBeInstanceOf(SettlementError)
    await expect(vendorConfirmsPaid(pool, buyer, lot)).rejects.toBeInstanceOf(SettlementError)
    await buyerReportsPaid(pool, buyer, lot)
    expect(await kinds(f.vendorId)).toContain("settlement_buyer_paid")
    await vendorConfirmsPaid(pool, f.vendorId, lot)
    expect((await purchasesFor(pool, buyer))[0]).toMatchObject({ status: "paid", successFeeCents: 149_00 })
    expect(await kinds(buyer)).toContain("settlement_paid")
    // Paid: details are no longer shown.
    expect(await vendorDetailsForBuyer(pool, buyer, lot)).toBeNull()
  })

  it("allows a default report only after the due time, then suspends the buyer everywhere", async () => {
    const buyer = await registerBidder(pool, f.saleId)
    const lot = await soldLot(buyer, 9_000)
    await expect(vendorReportsDefault(pool, f.vendorId, lot, "No payment received")).rejects.toThrow(/after the due time/)

    await pool.query(`update settlements set due_at = now() - interval '1 hour' where lot_id = $1`, [lot])
    expect(await sendOverdueNotices(pool)).toBe(1)
    expect(await sendOverdueNotices(pool)).toBe(0)
    expect(await kinds(buyer)).toContain("settlement_overdue")

    await expect(vendorReportsDefault(pool, f.vendorId, lot, "no")).rejects.toThrow(/short note/)
    await vendorReportsDefault(pool, f.vendorId, lot, "No payment after two reminders")
    const { rows } = await pool.query(`select status from sale_registrations where user_id = $1`, [buyer])
    expect(rows.map((r) => r.status)).toEqual(["suspended"])
    expect(await kinds(buyer)).toContain("settlement_defaulted")

    // Can't bid on another lot, and can't re-register while suspended.
    const next = await createLotRow(pool, f)
    const now = await dbNow(pool)
    await createEngineLot(pool, {
      config: { lotId: next, currency: "AUD", startCents: 1000_00, reserveCents: null, increments: DEFAULT_INCREMENTS, softCloseMs: 0, vendorId: f.vendorId },
      opensAt: now - 1000,
      closesAt: now + 10 * MIN,
      saleEventId: f.saleId,
    })
    await runLotCommand(pool, next, { type: "open" })
    const attempt = await placeBid(pool, { lotId: next, bidderId: buyer, maxCents: 1000_00, idempotencyKey: randomUUID() })
    expect(attempt).toMatchObject({ ok: false, reason: "not_approved" })
    const reg = { saleId: f.saleId, userId: buyer, requestedLimitCents: 5_000_00, connectedVendorIds: [], acceptConditions: true }
    await expect(requestRegistration(pool, reg)).rejects.toBeInstanceOf(RegistrationError)

    const admin = (await pool.query<{ id: string }>(`insert into "user" (id, name, email, "emailVerified", role) values (gen_random_uuid(), 'Admin', 'a-' || gen_random_uuid() || '@example.test', true, 'admin') returning id`)).rows[0].id
    await liftSuspension(pool, admin, buyer)
    await expect(requestRegistration(pool, reg)).rejects.toThrow(/suspended; contact/) // this sale's registration stays suspended until staff review it
  })

  it("holds a change of payment details for 48 hours, and warns buyers after it applies", async () => {
    const vendor = f.vendorId
    const r = await savePaymentDetails(pool, vendor, { accountName: "Somebody Else", bsb: "999 999", accountNumber: "87654321" })
    expect(r.immediate).toBe(false)
    expect(new Date(r.effectiveAt).getTime() - Date.now()).toBeGreaterThan(47 * 3_600_000)
    expect(await kinds(vendor)).toContain("payment_details_changed")
    let state = await paymentDetailsState(pool, vendor)
    expect(state.current?.accountNumber).toBe("12345678")
    expect(state.pending?.accountNumber).toBe("87654321")

    // Not due yet: nothing changes.
    expect(await applyDuePaymentDetails(pool)).toBe(0)
    await cancelPendingPaymentDetails(pool, vendor)
    expect((await paymentDetailsState(pool, vendor)).pending).toBeNull()

    await savePaymentDetails(pool, vendor, { accountName: "Test Stud Pty Ltd", bsb: "062000", accountNumber: "11112222" })
    await pool.query(`update vendor_payment_details set pending_effective_at = now() - interval '1 minute' where user_id = $1`, [vendor])
    expect(await applyDuePaymentDetails(pool)).toBe(1)
    state = await paymentDetailsState(pool, vendor)
    expect(state.current?.accountNumber).toBe("11112222")

    const buyer = await registerBidder(pool, f.saleId)
    const lot = await soldLot(buyer, 6_000)
    expect(await vendorDetailsForBuyer(pool, buyer, lot)).toMatchObject({ accountNumber: "11112222", changedRecently: true })
  })

  it("validates bank details", async () => {
    const user = (await registerBidder(pool, f.saleId))
    await expect(savePaymentDetails(pool, user, { accountName: "X Y", bsb: "12345", accountNumber: "12345678" })).rejects.toThrow(/BSB/)
    await expect(savePaymentDetails(pool, user, { accountName: "X Y", bsb: "123456", accountNumber: "12a45678" })).rejects.toThrow(/account number/)
  })
})
