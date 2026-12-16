/**
 * DEVELOPMENT ONLY: fills a local database with demo data.   npm run db:seed
 *
 * Test accounts (local only; all share the password below):
 *   admin@example.test    admin, two-factor on
 *   vendor@example.test   seller "Riverbank Standardbreds", two-factor on
 *   bidder@example.test   approved bidder in the live sale, two-factor on
 *   newbidder@example.test  registration waiting for approval, two-factor on
 *   admin2@example.test   second admin, two-factor on (approves voids and retractions)
 * The vendor also has one horse on Buy now (private sale): buy now A$18,000 or offers from A$12,000.
 * Get a current two-factor code with:  npm run dev:totp -- <email>
 */
import { readFileSync } from "node:fs"
import sharp from "sharp"
import { betterAuth } from "better-auth"
import { authOptions } from "../lib/auth/options"
import { getPool } from "../lib/db/pool"
import { addDocument, addPhoto, createHorse, moderateListing, submitForReview, updateHorse } from "../lib/listings"
import { approveRegistration, requestRegistration } from "../lib/registrations"
import { saveListing } from "../lib/private-treaty"
import { addLot, createSale, publishSale } from "../lib/sales"
import { createSellerAccount } from "../lib/sellers"

const TEST_PASSWORD = "harnessbid-dev-password"
const MIN = 60_000

const HORSES = [
  { name: "Midnight Courier", sex: "gelding", foaledYear: 2021, colour: "Bay", sire: "Captaintreacherous", dam: "Courier Girl", damSire: "Bettor's Delight", bestMile: "1:52.4", raceRecord: "28: 7-6-4, $96,350", start: 5000, reserve: 15000, tint: [40, 30, 20] },
  { name: "Southern Sapphire", sex: "mare", foaledYear: 2019, colour: "Brown", sire: "Art Major", dam: "Sapphire Sky", damSire: "Christian Cullen", bestMile: "1:54.1", raceRecord: "41: 9-8-7, $121,880", start: 8000, reserve: 20000, tint: [20, 25, 45] },
  { name: "Tasman Thunder", sex: "colt", foaledYear: 2024, colour: "Black", sire: "Somebeachsomewhere", dam: "Thunder Bay", damSire: "Mach Three", bestMile: null, raceRecord: null, start: 10000, reserve: null, tint: [15, 15, 15] },
  { name: "Ballarat Belle", sex: "filly", foaledYear: 2023, colour: "Bay", sire: "Always B Miki", dam: "Belle Of The Ball", damSire: "Bettor's Delight", bestMile: "1:57.0", raceRecord: "4: 1-1-0, $9,200", start: 3000, reserve: 8000, tint: [60, 35, 15] },
  { name: "Gippsland Gold", sex: "gelding", foaledYear: 2020, colour: "Chestnut", sire: "Sweet Lou", dam: "Golden Gully", damSire: "Grinfromeartoear", bestMile: "1:53.6", raceRecord: "35: 8-4-6, $64,075", start: 4000, reserve: null, tint: [90, 45, 10] },
]

async function photoFrom(file: string, variant: number, tint: number[]) {
  const img = sharp(readFileSync(file))
  const meta = await img.metadata()
  const w = meta.width!, h = meta.height!
  const cw = Math.round(w * 0.85), ch = Math.round(h * 0.85)
  return sharp(readFileSync(file))
    .extract({ left: Math.round((w - cw) * (variant / 2)), top: Math.round((h - ch) / 2), width: cw, height: ch })
    .resize(1200, 900, { fit: "cover" })
    .tint({ r: 128 + tint[0], g: 128 + tint[1], b: 128 + tint[2] })
    .jpeg()
    .toBuffer()
}

const FAKE_VET_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 120]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj 4 0 obj<</Length 60>>stream\nBT /F1 12 Tf 20 60 Td (DEMO vet report - not a real document) Tj ET\nendstream endobj 5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
)

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Seeding is disabled in production")
  const pool = getPool()
  const auth = betterAuth(authOptions(pool))

  async function account(email: string, name: string) {
    const res = await auth.api.signUpEmail({ body: { email, name, password: TEST_PASSWORD }, asResponse: true })
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")
    const headers = new Headers({ cookie })
    const enabled = await auth.api.enableTwoFactor({ body: { password: TEST_PASSWORD }, headers })
    if (!("totpURI" in enabled)) throw new Error("two-factor setup failed")
    const { createOTP } = await import("@better-auth/utils/otp")
    // Better Auth stores the secret encrypted; decrypt it to produce a valid first code.
    const { symmetricDecrypt } = await import("better-auth/crypto")
    const row = await pool.query<{ secret: string }>(`select t.secret from "twoFactor" t join "user" u on u.id = t."userId" where u.email = $1`, [email])
    const raw = await symmetricDecrypt({ key: process.env.BETTER_AUTH_SECRET!, data: row.rows[0].secret })
    await auth.api.verifyTOTP({ body: { code: await createOTP(raw, { digits: 6, period: 30 }).totp() }, headers })
    await pool.query(`update "user" set "emailVerified" = true where email = $1`, [email])
    const { rows } = await pool.query<{ id: string }>(`select id from "user" where email = $1`, [email])
    return rows[0].id
  }

  // Voids and retractions need a second admin to approve them. Added on its own so a
  // database seeded before the control room existed gets one too.
  async function ensureSecondAdmin() {
    const found = await pool.query(`select 1 from "user" where email = 'admin2@example.test'`)
    if (found.rowCount) return false
    const id = await account("admin2@example.test", "Sam Second-Admin")
    await pool.query(`update "user" set role = 'admin' where id = $1`, [id])
    return true
  }

  // A horse on Buy now (private treaty). Added on its own, like the second admin.
  async function ensurePrivateDemo() {
    if ((await pool.query(`select 1 from private_listings limit 1`)).rowCount) return false
    const ids = async (email: string) => (await pool.query<{ id: string }>(`select id from "user" where email = $1`, [email])).rows[0]?.id
    const [adminId, vendorId] = [await ids("admin@example.test"), await ids("vendor@example.test")]
    if (!adminId || !vendorId) return false
    const h = { name: "Coolabah Comet", sex: "gelding", foaledYear: 2020, colour: "Bay", sire: "Bettor's Delight", dam: "Comet Lady", damSire: "Christian Cullen", bestMile: "1:53.2", raceRecord: "31: 6-5-4, $71,240", locationText: "Bathurst, NSW", categorySlug: "racehorses" }
    const id = await createHorse(pool, vendorId, h)
    for (let p = 0; p < 3; p++) await addPhoto(pool, vendorId, id, await photoFrom(p % 2 ? "public/thekingman.jpg" : "public/hero-racing.png", p, [30, 40, 20]))
    await updateHorse(pool, vendorId, id, { ...h, description: `${h.name} is a bay gelding by ${h.sire} from ${h.dam}. Racing fit and ready to go to a new stable; offered privately between sales. (Demo listing.)` })
    await submitForReview(pool, vendorId, id)
    await moderateListing(pool, { horseId: id, adminId, decision: "approve" })
    await saveListing(pool, { id: vendorId, name: "Riley Vendor", twoFactorEnabled: true }, id, { buyNowCents: 18_000_00, acceptsOffers: true, minOfferCents: 12_000_00 })
    return true
  }

  const existing = await pool.query(`select 1 from "user" where email = 'admin@example.test'`)
  if (existing.rowCount) {
    if (await ensureSecondAdmin()) console.log("Added the second admin, admin2@example.test (approves voids and retractions).")
    if (await ensurePrivateDemo()) console.log("Added a Buy now demo horse, Coolabah Comet (/horses/buy-now).")
    console.log("Already seeded (admin@example.test exists). To start again: dropdb, createdb, npm run db:migrate, npm run db:seed")
    return pool.end()
  }

  console.log("creating accounts…")
  const admin = await account("admin@example.test", "Alex Admin")
  await pool.query(`update "user" set role = 'admin' where id = $1`, [admin])
  await ensureSecondAdmin()
  const vendor = await account("vendor@example.test", "Riley Vendor")
  const bidder = await account("bidder@example.test", "Bailey Bidder")
  const newbidder = await account("newbidder@example.test", "Noah Newbidder")

  console.log("creating listings…")
  await createSellerAccount(pool, vendor, { displayName: "Riverbank Standardbreds", accountType: "stud", locationText: "Menangle, NSW", bio: "Family-run standardbred breeders since 1987." })
  const horseIds: string[] = []
  for (const [i, h] of HORSES.entries()) {
    const id = await createHorse(pool, vendor, { ...h, locationText: i % 2 ? "Menangle, NSW" : "Bathurst, NSW", categorySlug: h.sex === "mare" ? "broodmares" : h.foaledYear >= 2024 ? "yearlings" : "racehorses" })
    for (let p = 0; p < 3; p++) await addPhoto(pool, vendor, id, await photoFrom(p % 2 ? "public/thekingman.jpg" : "public/hero-racing.png", p, h.tint))
    await updateHorse(pool, vendor, id, {
      ...h,
      locationText: i % 2 ? "Menangle, NSW" : "Bathurst, NSW",
      categorySlug: h.sex === "mare" ? "broodmares" : h.foaledYear >= 2024 ? "yearlings" : "racehorses",
      description: `${h.name} is a ${h.colour?.toLowerCase()} ${h.sex} by ${h.sire} from ${h.dam}. Sound, honest and well handled; trials and races on both tracks. Selling as part of a reduction in numbers. (Demo listing.)`,
    })
    await addDocument(pool, vendor, id, { kind: "vet_report", title: "Pre-sale vet check (demo)", contentType: "application/pdf", data: FAKE_VET_PDF })
    await submitForReview(pool, vendor, id)
    if (i < HORSES.length - 1) await moderateListing(pool, { horseId: id, adminId: admin, decision: "approve" })
    horseIds.push(id)
  }

  console.log("creating sales…")
  const now = Date.now()
  const live = await createSale(pool, admin, {
    name: "Summer Online Sale",
    description: "Racehorses and broodmares from leading NSW and Victorian studs.",
    opensAt: new Date(now + 1 * MIN),
    firstCloseAt: new Date(now + 25 * MIN),
    closeGapSeconds: 120,
    softCloseSeconds: 120,
    conditions: "DEMO conditions of sale. Bids are binding. A bid in the last two minutes extends the lot by two minutes. Deposit 10% within 24 hours, balance within 7 days.",
  })
  for (const [i, id] of horseIds.slice(0, 3).entries()) {
    await addLot(pool, admin, live, { horseId: id, startCents: HORSES[i].start * 100, reserveCents: HORSES[i].reserve ? HORSES[i].reserve! * 100 : null })
  }
  await publishSale(pool, admin, live)
  const upcoming = await createSale(pool, admin, {
    name: "Autumn Yearling and Racehorse Sale",
    description: "Next month's catalogue. Entries close a week before bidding opens.",
    opensAt: new Date(now + 7 * 24 * 60 * MIN),
    firstCloseAt: new Date(now + 9 * 24 * 60 * MIN),
    closeGapSeconds: 120,
    softCloseSeconds: 120,
    conditions: "DEMO conditions of sale.",
  })
  await addLot(pool, admin, upcoming, { horseId: horseIds[3], startCents: HORSES[3].start * 100, reserveCents: HORSES[3].reserve! * 100 })
  await publishSale(pool, admin, upcoming)

  console.log("registering bidders…")
  const reg = await requestRegistration(pool, { saleId: live, userId: bidder, requestedLimitCents: 100_000_00, connectedVendorIds: [], acceptConditions: true })
  await approveRegistration(pool, { registrationId: reg.id, adminId: admin, limitCents: 100_000_00 })
  await requestRegistration(pool, { saleId: live, userId: newbidder, requestedLimitCents: 40_000_00, connectedVendorIds: [], connectionNotes: "I trained for Riverbank in 2019", acceptConditions: true })

  await ensurePrivateDemo()

  console.log(`\nSeeded. Sign in at /login with any of: admin@ admin2@ vendor@ bidder@ newbidder@example.test`)
  console.log(`Password and two-factor instructions are at the top of scripts/seed.ts. The live sale opens in 1 minute.`)
  await pool.end()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
