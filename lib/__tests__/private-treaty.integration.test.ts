import { randomUUID } from "node:crypto"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { DEFAULT_INCREMENTS } from "../auction/increments"
import { createEngineLot } from "../auction/store"
import { createLotRow, createSaleFixture, createUser, dbNow, resetDatabase, TEST_DATABASE_URL, type SaleFixture } from "../auction/__tests__/pg-harness"
import { auditEntries } from "../control-room"
import { listNotifications } from "../notify/inbox"
import {
  activeListings,
  buyNow,
  expireOffers,
  listingBlocker,
  listingDetail,
  makeOffer,
  offersByBuyer,
  respondToOffer,
  saveListing,
  sellerListing,
  withdrawListing,
  type Actor,
} from "../private-treaty"

const $ = (d: number) => d * 100

describe.skipIf(!TEST_DATABASE_URL)("buy now and offers, private treaty (Postgres)", () => {
  let pool: Pool
  let f: SaleFixture
  let vendor: Actor

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL })
    await resetDatabase(pool)
    f = await createSaleFixture(pool)
    vendor = { id: f.vendorId, name: "Vendor", twoFactorEnabled: true }
  })

  afterAll(async () => {
    await pool?.end()
  })

  async function buyer(name = "Buyer", twoFactorEnabled = true): Promise<Actor> {
    return { id: await createUser(pool, { name, twoFactorEnabled }), name, twoFactorEnabled }
  }

  async function publishedHorse(status = "published") {
    const id = randomUUID()
    await pool.query(
      `insert into horses (id, seller_account_id, slug, name, sex, status, published_at) values ($1, $2, $3, 'Private Horse', 'gelding', $4, now())`,
      [id, f.sellerId, `p-${id.slice(0, 8)}`, status],
    )
    return id
  }

  async function listed(terms: { buyNow?: number | null; offers?: boolean; min?: number | null } = {}) {
    const horseId = await publishedHorse()
    const listingId = await saveListing(pool, vendor, horseId, {
      buyNowCents: terms.buyNow === undefined ? $(20_000) : terms.buyNow === null ? null : $(terms.buyNow),
      acceptsOffers: terms.offers ?? true,
      minOfferCents: terms.min ? $(terms.min) : null,
    })
    return { horseId, listingId }
  }

  const kinds = async (userId: string) => (await listNotifications(pool, userId)).map((n) => n.kind)
  const actions = async (listingId: string) => (await auditEntries(pool, { target: listingId })).map((e) => e.action).reverse()
  const offerIdOf = async (listingId: string, buyerId: string) =>
    (await pool.query<{ id: string }>(`select id from private_offers where listing_id = $1 and buyer_id = $2 and status = 'pending'`, [listingId, buyerId])).rows[0]?.id

  it("only lists published horses that aren't in an unfinished sale, with sensible terms", async () => {
    const draft = await publishedHorse("draft")
    expect(await listingBlocker(pool, draft)).toMatch(/approved and published/)

    const inSale = await publishedHorse()
    const lotId = await createLotRow(pool, f)
    await pool.query(`update lots set horse_id = $2 where id = $1`, [lotId, inSale])
    const now = await dbNow(pool)
    await createEngineLot(pool, {
      config: { lotId, currency: "AUD", startCents: $(1000), reserveCents: null, increments: DEFAULT_INCREMENTS, softCloseMs: 0, vendorId: f.vendorId },
      opensAt: now + 60_000,
      closesAt: now + 120_000,
      saleEventId: f.saleId,
    })
    expect(await listingBlocker(pool, inSale)).toMatch(/Test Sale/)
    await expect(saveListing(pool, vendor, inSale, { buyNowCents: $(5000), acceptsOffers: false, minOfferCents: null })).rejects.toThrow(/Test Sale/)

    const ok = await publishedHorse()
    await expect(saveListing(pool, vendor, ok, { buyNowCents: null, acceptsOffers: false, minOfferCents: null })).rejects.toThrow("Set a buy-now price")
    await expect(saveListing(pool, vendor, ok, { buyNowCents: $(5000), acceptsOffers: true, minOfferCents: $(6000) })).rejects.toThrow("below the buy-now")
    await expect(saveListing(pool, vendor, ok, { buyNowCents: 5050, acceptsOffers: false, minOfferCents: null })).rejects.toThrow("whole dollars")
    const someoneElse = await buyer()
    await expect(saveListing(pool, someoneElse, ok, { buyNowCents: $(5000), acceptsOffers: false, minOfferCents: null })).rejects.toThrow("not found")

    const id = await saveListing(pool, vendor, ok, { buyNowCents: $(5000), acceptsOffers: true, minOfferCents: null })
    // Saving again updates the same listing.
    expect(await saveListing(pool, vendor, ok, { buyNowCents: $(5500), acceptsOffers: true, minOfferCents: $(3000) })).toBe(id)
    expect((await activeListings(pool)).find((l) => l.id === id)).toMatchObject({ buyNowCents: $(5500), minOfferCents: $(3000) })
    expect(await actions(id)).toEqual(["private.list", "private.update"])
  })

  it("runs offer -> counter -> accept, sells the horse and closes everyone else's offers", async () => {
    const { horseId, listingId } = await listed({ buyNow: 20_000, min: 12_000 })
    const amy = await buyer("Amy")
    const ben = await buyer("Ben")

    await expect(makeOffer(pool, amy, listingId, { amountCents: $(10_000) })).rejects.toThrow("minimum offer")
    await expect(makeOffer(pool, amy, listingId, { amountCents: $(20_000) })).rejects.toThrow("Buy now instead")
    await expect(makeOffer(pool, vendor, listingId, { amountCents: $(15_000) })).rejects.toThrow("your own horse")

    const amyOffer = await makeOffer(pool, amy, listingId, { amountCents: $(15_000), message: "Can collect Saturday" })
    await expect(makeOffer(pool, amy, listingId, { amountCents: $(16_000) })).rejects.toThrow("already have an open offer")
    expect(await kinds(f.vendorId)).toContain("offer_received")
    await makeOffer(pool, ben, listingId, { amountCents: $(14_000) })

    // Amy can't accept her own offer; the vendor counters it.
    await expect(respondToOffer(pool, amy, amyOffer, { action: "accept" })).rejects.toThrow("waiting on the other side")
    await respondToOffer(pool, vendor, amyOffer, { action: "counter", amountCents: $(17_500), message: "Meet me at 17.5" })
    expect(await kinds(amy.id)).toContain("offer_countered")

    const counter = await offerIdOf(listingId, amy.id)
    expect((await listingDetail(pool, listingId, amy.id))!.thread.map((o) => [o.fromParty, o.status])).toEqual([
      ["buyer", "countered"],
      ["seller", "pending"],
    ])
    expect((await respondToOffer(pool, amy, counter, { action: "accept" })).sold).toBe(true)

    const detail = await listingDetail(pool, listingId, amy.id)
    expect(detail).toMatchObject({ status: "sold", soldPriceCents: $(17_500), buyerId: amy.id })
    expect((await pool.query(`select status from horses where id = $1`, [horseId])).rows[0].status).toBe("sold")
    expect((await activeListings(pool)).some((l) => l.id === listingId)).toBe(false)
    // Ben's open offer closed, and he was told.
    expect((await pool.query(`select status from private_offers where listing_id = $1 and buyer_id = $2`, [listingId, ben.id])).rows[0].status).toBe("closed")
    expect(await kinds(ben.id)).toContain("offer_closed")
    expect(await kinds(amy.id)).toContain("private_bought")
    expect(await kinds(f.vendorId)).toContain("private_sold")
    // The vendor sees the buyer's details to arrange payment.
    expect((await sellerListing(pool, horseId))!.buyer?.name).toBe("Amy")
    expect(await actions(listingId)).toEqual(["private.list", "offer.make", "offer.make", "offer.counter", "offer.accept"])
    // Nothing more can happen on a sold listing.
    await expect(makeOffer(pool, ben, listingId, { amountCents: $(19_000) })).rejects.toThrow("no longer for sale")
  })

  it("a buyer can counter the vendor's counter, and the vendor can accept", async () => {
    const { listingId } = await listed({ buyNow: null })
    const amy = await buyer()
    const first = await makeOffer(pool, amy, listingId, { amountCents: $(8000) })
    await respondToOffer(pool, vendor, first, { action: "counter", amountCents: $(11_000) })
    // A new offer from Amy counters the vendor's counter.
    const second = await makeOffer(pool, amy, listingId, { amountCents: $(9500) })
    expect((await pool.query(`select kind, parent_id from private_offers where id = $1`, [second])).rows[0]).toMatchObject({ kind: "counter" })
    expect((await respondToOffer(pool, vendor, second, { action: "accept" })).sold).toBe(true)
    expect((await offersByBuyer(pool, amy.id))[0]).toMatchObject({ soldToYou: true })
  })

  it("decline needs the recipient; withdraw needs the author", async () => {
    const { listingId } = await listed()
    const amy = await buyer()
    const o = await makeOffer(pool, amy, listingId, { amountCents: $(15_000) })
    await expect(respondToOffer(pool, vendor, o, { action: "withdraw" })).rejects.toThrow("Only whoever made")
    await respondToOffer(pool, vendor, o, { action: "decline", note: "Too low" })
    expect(await kinds(amy.id)).toContain("offer_declined")
    await expect(respondToOffer(pool, vendor, o, { action: "accept" })).rejects.toThrow("already declined")
    const again = await makeOffer(pool, amy, listingId, { amountCents: $(16_000) })
    await respondToOffer(pool, amy, again, { action: "withdraw" })
    expect(await kinds(f.vendorId)).toContain("offer_withdrawn")
  })

  it("buy now sells at the listed price, once, even with two buyers at the same moment", async () => {
    const { listingId } = await listed({ buyNow: 20_000 })
    const amy = await buyer("Amy")
    const ben = await buyer("Ben")
    await makeOffer(pool, ben, listingId, { amountCents: $(15_000) })
    await expect(buyNow(pool, amy, listingId, $(19_000))).rejects.toThrow("price has changed")
    const results = await Promise.allSettled([buyNow(pool, amy, listingId, $(20_000)), buyNow(pool, ben, listingId, $(20_000))])
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    const { rows } = await pool.query(`select status, sold_price_cents from private_listings where id = $1`, [listingId])
    expect(rows[0]).toMatchObject({ status: "sold", sold_price_cents: String($(20_000)) })
    expect((await pool.query(`select count(*)::int as n from private_offers where listing_id = $1 and status = 'pending'`, [listingId])).rows[0].n).toBe(0)
    expect(await actions(listingId)).toContain("private.buy_now")
  })

  it("buyers need two-factor and no non-payment suspension; offers-only listings have no buy now", async () => {
    const { listingId } = await listed({ buyNow: null })
    const noMfa = await buyer("No MFA", false)
    await expect(makeOffer(pool, noMfa, listingId, { amountCents: $(5000) })).rejects.toThrow("two-factor")
    const suspended = await buyer()
    await pool.query(`insert into bidder_suspensions (user_id, reason) values ($1, 'Unpaid lot')`, [suspended.id])
    await expect(makeOffer(pool, suspended, listingId, { amountCents: $(5000) })).rejects.toThrow("suspended")
    await expect(buyNow(pool, await buyer(), listingId, $(5000))).rejects.toThrow("no buy-now price")

    const buyOnly = await listed({ buyNow: 9000, offers: false })
    await expect(makeOffer(pool, await buyer(), buyOnly.listingId, { amountCents: $(5000) })).rejects.toThrow("buy now only")
  })

  it("offers expire: a late response fails and the worker step tells both sides", async () => {
    const { listingId } = await listed()
    const amy = await buyer()
    const o = await makeOffer(pool, amy, listingId, { amountCents: $(15_000), ttlHours: 24 })
    const { rows } = await pool.query(`select expires_at - created_at as ttl from private_offers where id = $1`, [o])
    expect(rows[0].ttl.hours ?? rows[0].ttl.days * 24).toBe(24)
    await pool.query(`update private_offers set expires_at = now() - interval '1 second' where id = $1`, [o])
    expect(await respondToOffer(pool, vendor, o, { action: "accept" })).toEqual({ sold: false, expired: true })
    expect((await pool.query(`select h.status from horses h join private_listings p on p.horse_id = h.id where p.id = $1`, [listingId])).rows[0].status).toBe("published")

    const o2 = await makeOffer(pool, amy, listingId, { amountCents: $(15_500) })
    await pool.query(`update private_offers set expires_at = now() - interval '1 second' where id = $1`, [o2])
    expect(await expireOffers(pool)).toBe(1)
    expect(await kinds(amy.id)).toContain("offer_expired")
    expect(await kinds(f.vendorId)).toContain("offer_expired")
    expect(await expireOffers(pool)).toBe(0)
  })

  it("withdrawing the listing closes open offers", async () => {
    const { listingId } = await listed()
    const amy = await buyer()
    await makeOffer(pool, amy, listingId, { amountCents: $(15_000) })
    await expect(withdrawListing(pool, amy, listingId)).rejects.toThrow("not found")
    await withdrawListing(pool, vendor, listingId)
    expect((await pool.query(`select status from private_offers where listing_id = $1`, [listingId])).rows[0].status).toBe("closed")
    expect(await kinds(amy.id)).toContain("offer_closed")
    await expect(makeOffer(pool, amy, listingId, { amountCents: $(15_000) })).rejects.toThrow("no longer for sale")
  })
})
