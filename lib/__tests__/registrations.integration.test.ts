import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createLotRow, createSaleFixture, createUser, resetDatabase, TEST_DATABASE_URL, type SaleFixture } from "../auction/__tests__/pg-harness"
import {
  approveRegistration,
  myRegistrations,
  pendingRegistrations,
  rejectRegistration,
  RegistrationError,
  requestRegistration,
  saleVendors,
} from "../registrations"

describe.skipIf(!TEST_DATABASE_URL)("bidder registration and approval (Postgres)", () => {
  let pool: Pool
  let f: SaleFixture
  let admin: string

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL })
    await resetDatabase(pool)
    f = await createSaleFixture(pool)
    await pool.query(`update sale_events set status = 'scheduled' where id = $1`, [f.saleId])
    await createLotRow(pool, f)
    admin = await createUser(pool, { role: "admin" })
  })

  afterAll(async () => {
    await pool?.end()
  })

  it("lists the sale's vendors and keeps only real vendors in a declaration", async () => {
    expect(await saleVendors(pool, f.saleId)).toEqual([{ userId: f.vendorId, name: "Test Stud" }])
    const bidder = await createUser(pool)
    await requestRegistration(pool, {
      saleId: f.saleId,
      userId: bidder,
      requestedLimitCents: 50_000_00,
      connectedVendorIds: [f.vendorId, "00000000-0000-4000-8000-000000000000"],
      acceptConditions: true,
    })
    const pending = (await pendingRegistrations(pool)).find((p) => p.userId === bidder)!
    expect(pending.connectedVendors).toEqual(["Test Stud"])
    expect(pending.requestedLimitCents).toBe(50_000_00)
  })

  it("requires accepted conditions and a sensible limit", async () => {
    const bidder = await createUser(pool)
    const base = { saleId: f.saleId, userId: bidder, connectedVendorIds: [], requestedLimitCents: 20_000_00, acceptConditions: true }
    await expect(requestRegistration(pool, { ...base, acceptConditions: false })).rejects.toBeInstanceOf(RegistrationError)
    await expect(requestRegistration(pool, { ...base, requestedLimitCents: 500 })).rejects.toBeInstanceOf(RegistrationError)
  })

  it("approves with a limit and paddle number, notifies and emails the bidder, and audits", async () => {
    const bidder = await createUser(pool)
    const reg = await requestRegistration(pool, { saleId: f.saleId, userId: bidder, requestedLimitCents: 30_000_00, connectedVendorIds: [], acceptConditions: true })
    const { paddleNumber } = await approveRegistration(pool, { registrationId: reg.id, adminId: admin, limitCents: 25_000_00 })
    expect(paddleNumber).toBeGreaterThanOrEqual(100)
    const mine = await myRegistrations(pool, bidder)
    expect(mine[0]).toMatchObject({ status: "approved", limitCents: 25_000_00, paddleNumber })
    const notes = await pool.query(`select kind from notifications where user_id = $1`, [bidder])
    expect(notes.rows.map((r) => r.kind)).toEqual(["registration_approved"])
    const mail = await pool.query(`select count(*)::int as n from email_outbox where to_address = $1`, [`${bidder}@example.test`])
    expect(mail.rows[0].n).toBe(1)
    const log = await pool.query(`select action from audit_log where target_id = $1 order by id`, [reg.id])
    expect(log.rows.map((r) => r.action)).toEqual(["registration.request", "registration.approve"])
    await expect(
      requestRegistration(pool, { saleId: f.saleId, userId: bidder, requestedLimitCents: 30_000_00, connectedVendorIds: [], acceptConditions: true }),
    ).rejects.toThrow(/already approved/)
  })

  it("gives concurrent approvals distinct paddle numbers", async () => {
    const regs = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const u = await createUser(pool)
        return requestRegistration(pool, { saleId: f.saleId, userId: u, requestedLimitCents: 10_000_00, connectedVendorIds: [], acceptConditions: true })
      }),
    )
    const paddles = await Promise.all(regs.map((r) => approveRegistration(pool, { registrationId: r.id, adminId: admin, limitCents: 10_000_00 })))
    expect(new Set(paddles.map((p) => p.paddleNumber)).size).toBe(6)
  })

  it("blocks admins approving themselves, and rejections need a reason", async () => {
    const reg = await requestRegistration(pool, { saleId: f.saleId, userId: admin, requestedLimitCents: 10_000_00, connectedVendorIds: [], acceptConditions: true })
    await expect(approveRegistration(pool, { registrationId: reg.id, adminId: admin, limitCents: 10_000_00 })).rejects.toThrow(/own/)
    const other = await createUser(pool, { role: "admin" })
    await expect(rejectRegistration(pool, { registrationId: reg.id, adminId: other, note: " " })).rejects.toThrow(/reason/)
    await rejectRegistration(pool, { registrationId: reg.id, adminId: other, note: "Identity not confirmed" })
    expect((await myRegistrations(pool, admin))[0]).toMatchObject({ status: "rejected", reviewNote: "Identity not confirmed" })
  })
})
