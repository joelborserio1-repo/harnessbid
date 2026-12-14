/**
 * DEVELOPMENT ONLY: creates a fresh live sale for trying out bidding, after the seeded
 * one has finished.   npm run dev:live-sale [-- <minutes until first close>]
 *
 * Needs the seed accounts (npm run db:seed). Adds three demo horses for the vendor, a sale
 * that opens in 30 seconds with lots closing 2 minutes apart, and approves both
 * bidder@example.test (limit A$100,000) and newbidder@example.test (limit A$40,000).
 */
import sharp from "sharp"
import { getPool } from "../lib/db/pool"
import { addDocument, addPhoto, createHorse, moderateListing, submitForReview, updateHorse } from "../lib/listings"
import { approveRegistration, requestRegistration } from "../lib/registrations"
import { addLot, createSale, publishSale } from "../lib/sales"

const MIN = 60_000
const NAMES = ["Harbour Lights", "Western Dancer", "Bluegum Express", "Coastal Ripple", "Silver Wattle", "Riverina Rose", "Outback Arrow", "Highland Mist"]
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Disabled in production")
  const firstCloseMinutes = Number(process.argv[2] ?? 20)
  if (!(firstCloseMinutes >= 2)) throw new Error("First close must be at least 2 minutes away")
  const pool = getPool()
  const ids = async (email: string) => (await pool.query<{ id: string }>(`select id from "user" where email = $1`, [email])).rows[0]?.id
  const [admin, vendor, bidder, newbidder] = await Promise.all(
    ["admin@example.test", "vendor@example.test", "bidder@example.test", "newbidder@example.test"].map(ids),
  )
  if (!admin || !vendor || !bidder || !newbidder) throw new Error("Seed accounts missing: run npm run db:seed first")

  const stamp = new Date().toISOString().slice(5, 16).replace("T", " ")
  const horseIds: string[] = []
  for (let i = 0; i < 3; i++) {
    const name = `${NAMES[(Date.now() / MIN + i) % NAMES.length | 0]} ${Math.floor(Math.random() * 90 + 10)}`
    const id = await createHorse(pool, vendor, { name, sex: i === 1 ? "mare" : "gelding", foaledYear: 2020 + i, sire: "Bettor's Delight", dam: "Demo Mare", colour: "Bay" })
    for (let p = 0; p < 3; p++) {
      const img = await sharp("public/thekingman.jpg").resize(1200, 900, { fit: "cover", position: ["left", "centre", "right"][p] }).modulate({ hue: i * 40 + p * 10 }).jpeg().toBuffer()
      await addPhoto(pool, vendor, id, img)
    }
    await updateHorse(pool, vendor, id, {
      name, sex: i === 1 ? "mare" : "gelding", foaledYear: 2020 + i, sire: "Bettor's Delight", dam: "Demo Mare", colour: "Bay",
      locationText: "Menangle, NSW",
      description: `${name} is a demo horse created for testing live bidding. Sound, honest and well handled. (Demo listing.)`,
    })
    await addDocument(pool, vendor, id, { kind: "vet_report", title: "Pre-sale vet check (demo)", contentType: "application/pdf", data: PDF })
    await submitForReview(pool, vendor, id)
    await moderateListing(pool, { horseId: id, adminId: admin, decision: "approve" })
    horseIds.push(id)
  }

  const now = Date.now()
  const sale = await createSale(pool, admin, {
    name: `Test Live Sale ${stamp}`,
    description: "Demo sale for trying out live bidding.",
    opensAt: new Date(now + 30_000),
    firstCloseAt: new Date(now + firstCloseMinutes * MIN),
    closeGapSeconds: 120,
    softCloseSeconds: 120,
    conditions: "DEMO conditions of sale. Bids are binding. A bid in the last two minutes extends the lot by two minutes.",
  })
  const prices = [[5000, 12000], [8000, null], [3000, 6000]] as const
  for (const [i, id] of horseIds.entries()) {
    await addLot(pool, admin, sale, { horseId: id, startCents: prices[i][0] * 100, reserveCents: prices[i][1] ? prices[i][1]! * 100 : null })
  }
  await publishSale(pool, admin, sale)

  for (const [userId, limit] of [[bidder, 100_000_00], [newbidder, 40_000_00]] as const) {
    const reg = await requestRegistration(pool, { saleId: sale, userId, requestedLimitCents: limit, connectedVendorIds: [], acceptConditions: true })
    await approveRegistration(pool, { registrationId: reg.id, adminId: admin, limitCents: limit })
  }

  const { rows } = await pool.query<{ slug: string }>(`select slug from sale_events where id = $1`, [sale])
  console.log(`Created /sale-events/${rows[0].slug}: opens in 30 s, first lot closes in ${firstCloseMinutes} min.`)
  console.log(`bidder@ and newbidder@example.test are approved. Keep npm run worker running so lots open and close.`)
  await pool.end()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
