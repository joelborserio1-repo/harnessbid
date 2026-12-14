import sharp from "sharp"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { readLot } from "../auction/store"
import { createUser, resetDatabase, TEST_DATABASE_URL } from "../auction/__tests__/pg-harness"
import {
  addDocument,
  addPhoto,
  createHorse,
  ListingError,
  moderateListing,
  openDocument,
  pendingListings,
  submitForReview,
  updateHorse,
} from "../listings"
import { addLot, createSale, eligibleHorses, moveLot, publishSale, SaleError, syncSaleStatuses, withdrawLot, getSaleForAdmin } from "../sales"
import { createSellerAccount } from "../sellers"

const photo = (w = 1200, h = 900) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 120, g: 80, b: 40 } } }).jpeg().toBuffer()
const HOUR = 3_600_000

describe.skipIf(!TEST_DATABASE_URL)("listings, moderation and the sale builder (Postgres)", () => {
  let pool: Pool
  let vendor: string
  let admin: string

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL })
    await resetDatabase(pool)
    vendor = await createUser(pool, { name: "Vera Vendor" })
    admin = await createUser(pool, { role: "admin" })
  })

  afterAll(async () => {
    await pool?.end()
  })

  async function approvedHorse(name: string) {
    const id = await createHorse(pool, vendor, { name, sex: "gelding", foaledYear: 2021, sire: "Captaintreacherous", dam: "Some Mare" })
    for (let i = 0; i < 3; i++) await addPhoto(pool, vendor, id, await photo())
    await updateHorse(pool, vendor, id, { name, sex: "gelding", foaledYear: 2021, description: "A sound, honest gelding with good gate speed and a winning record." })
    await submitForReview(pool, vendor, id)
    await moderateListing(pool, { horseId: id, adminId: admin, decision: "approve" })
    return id
  }

  it("needs a seller profile, validates fields, and makes unique slugs", async () => {
    await expect(createHorse(pool, vendor, { name: "Nope", sex: "gelding" })).rejects.toThrow(/seller profile/)
    const seller = await createSellerAccount(pool, vendor, { displayName: "Vera's Stud", accountType: "stud" })
    expect(seller.slug).toBe("vera-s-stud")
    await expect(createHorse(pool, vendor, { name: "", sex: "gelding" })).rejects.toBeInstanceOf(ListingError)
    await expect(createHorse(pool, vendor, { name: "X", sex: "unicorn" })).rejects.toBeInstanceOf(ListingError)
    const a = await createHorse(pool, vendor, { name: "Twin Name", sex: "mare" })
    const b = await createHorse(pool, vendor, { name: "Twin Name", sex: "mare" })
    const { rows } = await pool.query(`select slug from horses where id = any($1) order by slug`, [[a, b]])
    expect(rows.map((r) => r.slug)).toEqual(["twin-name", "twin-name-2"])
  })

  it("processes photos, rejects small or fake images, and enforces the media standard", async () => {
    const id = await createHorse(pool, vendor, { name: "Photo Test", sex: "filly" })
    await expect(addPhoto(pool, vendor, id, await photo(400, 300))).rejects.toThrow(/800px/)
    await expect(addPhoto(pool, vendor, id, Buffer.from("not an image"))).rejects.toThrow(/photo/)
    const p = await addPhoto(pool, vendor, id, await photo(4000, 3000))
    const meta = await pool.query(`select width, height, is_primary from horse_media where id = $1`, [p.id])
    expect(meta.rows[0]).toMatchObject({ width: 2000, height: 1500, is_primary: true })
    await expect(submitForReview(pool, vendor, id)).rejects.toThrow(/at least 3 photos/)
    const stranger = await createUser(pool)
    await expect(addPhoto(pool, stranger, id, await photo())).rejects.toThrow(/not found/)
  })

  it("moderation: queue, reject needs a note, approve publishes and notifies the vendor", async () => {
    const id = await createHorse(pool, vendor, { name: "Queue Horse", sex: "colt" })
    for (let i = 0; i < 3; i++) await addPhoto(pool, vendor, id, await photo())
    await updateHorse(pool, vendor, id, { name: "Queue Horse", sex: "colt", description: "Well-bred colt, broken in and going nicely; vet checked in November." })
    await submitForReview(pool, vendor, id)
    expect((await pendingListings(pool)).map((p) => p.id)).toContain(id)
    await expect(moderateListing(pool, { horseId: id, adminId: admin, decision: "reject" })).rejects.toThrow(/fix/)
    await expect(moderateListing(pool, { horseId: id, adminId: vendor, decision: "approve" })).rejects.toThrow(/own/)
    await moderateListing(pool, { horseId: id, adminId: admin, decision: "approve" })
    const { rows } = await pool.query(`select status, published_at is not null as pub from horses where id = $1`, [id])
    expect(rows[0]).toEqual({ status: "published", pub: true })
    const n = await pool.query(`select kind from notifications where user_id = $1 and kind = 'listing_approved'`, [vendor])
    expect(n.rowCount).toBeGreaterThan(0)
  })

  it("vet documents: only PDFs/images, visible to vendor, admin and approved bidders, views logged", async () => {
    const id = await approvedHorse("Doc Horse")
    await expect(addDocument(pool, vendor, id, { kind: "vet_report", title: "Vet", contentType: "application/pdf", data: Buffer.from("hello") })).rejects.toThrow(/PDF/)
    const docId = await addDocument(pool, vendor, id, { kind: "vet_report", title: "Vet report", contentType: "application/pdf", data: Buffer.from("%PDF-1.4 test") })
    const outsider = await createUser(pool)
    expect(await openDocument(pool, docId, outsider, null)).toBeNull()
    expect(await openDocument(pool, docId, vendor, null)).not.toBeNull()
    const saleId = await createSale(pool, admin, { name: "Doc Sale", opensAt: new Date(Date.now() + HOUR), firstCloseAt: new Date(Date.now() + 2 * HOUR), closeGapSeconds: 120, softCloseSeconds: 120, conditions: "Standard conditions." })
    await addLot(pool, admin, saleId, { horseId: id, startCents: 1000_00, reserveCents: null })
    const bidder = await createUser(pool)
    await pool.query(`insert into sale_registrations (sale_event_id, user_id, status) values ($1, $2, 'approved')`, [saleId, bidder])
    expect(await openDocument(pool, docId, bidder, "1.2.3.4")).toMatchObject({ title: "Vet report" })
    const views = await pool.query(`select user_id, ip_address from document_views where document_id = $1`, [docId])
    expect(views.rows).toEqual([{ user_id: bidder, ip_address: "1.2.3.4" }])
  })

  it("builds and publishes a sale: lot order, staggered closes, engine lots, vendor as connected party", async () => {
    const h1 = await approvedHorse("Lot One")
    const h2 = await approvedHorse("Lot Two")
    const h3 = await approvedHorse("Lot Three")
    const opens = new Date(Date.now() + HOUR)
    const first = new Date(Date.now() + 3 * HOUR)
    const saleId = await createSale(pool, admin, { name: "Summer Sale", opensAt: opens, firstCloseAt: first, closeGapSeconds: 120, softCloseSeconds: 120 })
    const l1 = await addLot(pool, admin, saleId, { horseId: h1, startCents: 2000_00, reserveCents: 5000_00 })
    await addLot(pool, admin, saleId, { horseId: h2, startCents: 2000_00, reserveCents: null })
    const l3 = await addLot(pool, admin, saleId, { horseId: h3, startCents: 2000_00, reserveCents: null })
    await expect(addLot(pool, admin, saleId, { horseId: h1, startCents: 2000_00, reserveCents: null })).rejects.toThrow(/already entered/)
    await expect(addLot(pool, admin, saleId, { horseId: h2, startCents: 2050, reserveCents: null })).rejects.toBeInstanceOf(SaleError)
    expect((await eligibleHorses(pool)).map((h) => h.name)).not.toContain("Lot One")

    await moveLot(pool, admin, l3, -1) // Lot Three becomes lot 2
    await expect(publishSale(pool, admin, saleId)).rejects.toThrow(/conditions/)
    await pool.query(`update sale_events set conditions = 'Conditions of sale apply.' where id = $1`, [saleId])
    await publishSale(pool, admin, saleId)

    const sale = (await getSaleForAdmin(pool, saleId))!
    expect(sale.status).toBe("scheduled")
    expect(sale.lots.map((l) => l.horseName)).toEqual(["Lot One", "Lot Three", "Lot Two"])
    expect(sale.lots.map((l) => l.state!.closesAt - first.getTime())).toEqual([0, 120_000, 240_000])
    const engine = await readLot(pool, l1)
    expect(engine).toMatchObject({ status: "scheduled", opensAt: opens.getTime(), config: { reserveCents: 5000_00, vendorId: vendor } })
    await expect(addLot(pool, admin, saleId, { horseId: await approvedHorse("Late"), startCents: 1000_00, reserveCents: null })).rejects.toThrow(/published/)
  })

  it("withdraws before opening (vendor or admin, with reason) and keeps sale status in sync", async () => {
    const h = await approvedHorse("Withdraw Me")
    const h2 = await approvedHorse("Stays In")
    const saleId = await createSale(pool, admin, {
      name: "Withdraw Sale",
      opensAt: new Date(Date.now() + 1000),
      firstCloseAt: new Date(Date.now() + HOUR),
      closeGapSeconds: 60,
      softCloseSeconds: 60,
      conditions: "Conditions.",
    })
    const lot = await addLot(pool, admin, saleId, { horseId: h, startCents: 1000_00, reserveCents: null })
    const lot2 = await addLot(pool, admin, saleId, { horseId: h2, startCents: 1000_00, reserveCents: null })
    await publishSale(pool, admin, saleId)
    const stranger = await createUser(pool)
    await expect(withdrawLot(pool, { id: stranger, role: "member" }, lot, "No")).rejects.toThrow(/vendor/)
    await expect(withdrawLot(pool, { id: vendor, role: "member" }, lot, " ")).rejects.toThrow(/reason/)
    await withdrawLot(pool, { id: vendor, role: "member" }, lot, "Minor injury")
    expect((await readLot(pool, lot)).status).toBe("withdrawn")

    await new Promise((r) => setTimeout(r, 1100))
    const { runScheduler } = await import("../auction/scheduler")
    await runScheduler(pool)
    expect((await readLot(pool, lot)).status).toBe("withdrawn")
    expect((await readLot(pool, lot2)).status).toBe("open")
    await expect(withdrawLot(pool, { id: admin, role: "admin" }, lot2, "Too late")).rejects.toThrow(/two HarnessBid approvers/)
    await syncSaleStatuses(pool)
    expect((await pool.query(`select status from sale_events where id = $1`, [saleId])).rows[0].status).toBe("live")
  })
})
