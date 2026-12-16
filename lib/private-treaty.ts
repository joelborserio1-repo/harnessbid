/**
 * Private treaty: buy now and make an offer on published horses between sales.
 *
 * - A vendor lists a published horse with a buy-now price, open offers, or both (with an
 *   optional minimum offer). A horse can't be listed while it's in a sale that hasn't finished.
 * - A buyer makes an offer; the vendor accepts, declines or counters; the buyer can accept,
 *   decline or counter that, and so on. Each proposal expires (24, 48 or 72 hours). Either side
 *   can withdraw their own open proposal. One open proposal per buyer per listing.
 * - Buy now, or accepting any proposal, marks the listing and horse sold and closes every
 *   other open offer, all in one transaction under the listing's row lock.
 * - Buyers need two-factor on and no active non-payment suspension (the same rules as bidding).
 * - Every step is written to audit_log; both sides get notifications.
 *
 * TODO(settlement): payment isn't connected (no provider chosen in Phase 1). A sale is recorded
 * on the listing (buyer, price, time) and both sides are told to arrange payment and the
 * HarnessWeb transfer directly. Hook settlement in at `recordSale` once a provider is chosen.
 *
 * Server-only.
 */
import type { Pool, PoolClient } from "pg"
import { formatAud } from "@/lib/fees"
import { audit, notify } from "@/lib/notify/notifications"
import { activeSuspension } from "@/lib/settlements"
import { mediaUrl } from "@/lib/storage"

export class OfferError extends Error {}

type Db = Pool | PoolClient

export const OFFER_TTL_HOURS = [24, 48, 72] as const
export const DEFAULT_TTL_HOURS = 48
/** Sanity cap on any price or offer (A$10 million). */
const MAX_CENTS = 10_000_000_00

export interface Actor {
  id: string
  name: string
  twoFactorEnabled: boolean
}

function ttlHours(raw: number | undefined): number {
  return OFFER_TTL_HOURS.includes(raw as 24) ? (raw as number) : DEFAULT_TTL_HOURS
}

function wholeDollars(cents: number | null | undefined, label: string): number {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) throw new OfferError(`Enter ${label}`)
  if (!Number.isInteger(cents) || cents <= 0 || cents % 100 !== 0) throw new OfferError(`${label[0].toUpperCase()}${label.slice(1)} must be whole dollars`)
  if (cents > MAX_CENTS) throw new OfferError(`${label[0].toUpperCase()}${label.slice(1)} is too large`)
  return cents
}

function cleanMessage(raw: string | null | undefined): string | null {
  const m = (raw ?? "").trim()
  if (m.length > 500) throw new OfferError("Keep messages under 500 characters")
  return m || null
}

async function assertCanBuy(db: Db, user: Actor) {
  if (!user.twoFactorEnabled) throw new OfferError("Turn on two-factor sign-in (Account > Security) before buying or making offers")
  const s = await activeSuspension(db, user.id)
  if (s) throw new OfferError("Your buying is suspended because of an unpaid purchase. Contact HarnessBid.")
}

const label = (horse: string) => horse
const listingLink = (id: string) => `/horses/buy-now/${id}`
const sellerLink = (horseId: string) => `/dashboard/listings/${horseId}`

// ---------------------------------------------------------------------------
// Vendor: listing

interface HorseForListing {
  id: string
  name: string
  status: string
  owner: string
  blockedBySale: string | null
}

async function horseForListing(db: Db, horseId: string): Promise<HorseForListing | null> {
  const { rows } = await db.query<HorseForListing>(
    `select h.id, h.name, h.status, s.owner_user_id as owner,
            (select se.name from lots l join sale_events se on se.id = l.sale_event_id
               left join engine_lots e on e.lot_id = l.id
              where l.horse_id = h.id and l.status <> 'withdrawn'
                and se.status <> 'cancelled'
                and (e.state is null
                     or e.state->>'status' in ('scheduled', 'open', 'paused')
                     or (e.state->>'status' = 'closed' and e.state->>'outcome' = 'sold'))
              limit 1) as "blockedBySale"
       from horses h join seller_accounts s on s.id = h.seller_account_id where h.id = $1`,
    [horseId],
  )
  return rows[0] ?? null
}

/** Why the horse can't be listed privately right now, or null if it can. */
export async function listingBlocker(db: Db, horseId: string): Promise<string | null> {
  const h = await horseForListing(db, horseId)
  if (!h) return "Listing not found"
  if (h.status === "sold") return "This horse has been sold"
  if (h.status !== "published") return "The listing needs to be approved and published first"
  if (h.blockedBySale) return `It's in ${h.blockedBySale}. You can list it privately if it passes in or is withdrawn.`
  return null
}

export interface ListingTerms {
  buyNowCents: number | null
  acceptsOffers: boolean
  minOfferCents: number | null
}

function validateTerms(t: ListingTerms): ListingTerms {
  const buyNowCents = t.buyNowCents === null ? null : wholeDollars(t.buyNowCents, "the buy-now price")
  const minOfferCents = !t.acceptsOffers || t.minOfferCents === null ? null : wholeDollars(t.minOfferCents, "the minimum offer")
  if (buyNowCents === null && !t.acceptsOffers) throw new OfferError("Set a buy-now price, accept offers, or both")
  if (buyNowCents !== null && minOfferCents !== null && minOfferCents >= buyNowCents) {
    throw new OfferError("The minimum offer must be below the buy-now price")
  }
  return { buyNowCents, acceptsOffers: t.acceptsOffers, minOfferCents }
}

/** Creates the horse's private listing, or updates the terms of its active one. Returns the listing id. */
export async function saveListing(pool: Pool, user: Actor, horseId: string, raw: ListingTerms): Promise<string> {
  const terms = validateTerms(raw)
  const h = await horseForListing(pool, horseId)
  if (!h || h.owner !== user.id) throw new OfferError("Listing not found")
  const existing = await pool.query<{ id: string }>(`select id from private_listings where horse_id = $1 and status = 'active'`, [horseId])
  if (existing.rowCount) {
    const id = existing.rows[0].id
    await pool.query(
      `update private_listings set buy_now_cents = $2, accepts_offers = $3, min_offer_cents = $4 where id = $1 and status = 'active'`,
      [id, terms.buyNowCents, terms.acceptsOffers, terms.minOfferCents],
    )
    await audit(pool, { actorId: user.id, action: "private.update", targetType: "private_listing", targetId: id, detail: { ...terms } })
    return id
  }
  const blocker = await listingBlocker(pool, horseId)
  if (blocker) throw new OfferError(blocker)
  try {
    const { rows } = await pool.query<{ id: string }>(
      `insert into private_listings (horse_id, seller_id, buy_now_cents, accepts_offers, min_offer_cents) values ($1, $2, $3, $4, $5) returning id`,
      [horseId, user.id, terms.buyNowCents, terms.acceptsOffers, terms.minOfferCents],
    )
    await audit(pool, { actorId: user.id, action: "private.list", targetType: "private_listing", targetId: rows[0].id, detail: { horseId, ...terms } })
    return rows[0].id
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new OfferError("This horse is already listed")
    throw error
  }
}

export async function withdrawListing(pool: Pool, user: Actor, listingId: string): Promise<void> {
  await inTransaction(pool, async (client) => {
    const listing = await lockListing(client, listingId)
    if (listing.seller_id !== user.id) throw new OfferError("Listing not found")
    if (listing.status !== "active") throw new OfferError(`This listing is already ${listing.status}`)
    await client.query(`update private_listings set status = 'withdrawn' where id = $1`, [listingId])
    const closed = await closeOpenOffers(client, listingId, null, "The vendor withdrew the listing")
    for (const buyerId of closed) {
      await notify(client, {
        userId: buyerId,
        kind: "offer_closed",
        title: `${listing.horse} is no longer for sale`,
        body: `The vendor withdrew ${listing.horse}, so your open offer has closed.`,
        link: listingLink(listingId),
        dedupeKey: `offer_closed:withdrawn:${listingId}:${buyerId}`,
      })
    }
    await audit(client, { actorId: user.id, action: "private.withdraw", targetType: "private_listing", targetId: listingId, detail: { offersClosed: closed.length } })
  })
}

// ---------------------------------------------------------------------------
// Offers

interface LockedListing {
  id: string
  horse_id: string
  horse: string
  seller_id: string
  status: string
  buy_now_cents: string | null
  accepts_offers: boolean
  min_offer_cents: string | null
}

async function lockListing(client: PoolClient, listingId: string): Promise<LockedListing> {
  const { rows } = await client.query<LockedListing>(
    `select p.id, p.horse_id, h.name as horse, p.seller_id, p.status, p.buy_now_cents, p.accepts_offers, p.min_offer_cents
       from private_listings p join horses h on h.id = p.horse_id where p.id = $1 for update of p`,
    [listingId],
  )
  if (!rows[0]) throw new OfferError("Listing not found")
  return rows[0]
}

async function inTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query("begin")
    const out = await fn(client)
    await client.query("commit")
    return out
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/** Marks pending offers on the listing closed (except `keep`); returns the buyers affected. */
async function closeOpenOffers(client: PoolClient, listingId: string, keep: string | null, note: string): Promise<string[]> {
  const { rows } = await client.query<{ buyer_id: string }>(
    `update private_offers set status = 'closed', responded_at = now(), response_note = $3
      where listing_id = $1 and status = 'pending' and ($2::bigint is null or id <> $2) returning buyer_id`,
    [listingId, keep, note],
  )
  return [...new Set(rows.map((r) => r.buyer_id))]
}

/** Checks an amount a buyer proposes against the listing's terms. */
function checkBuyerAmount(listing: LockedListing, amountCents: number) {
  if (listing.min_offer_cents && amountCents < Number(listing.min_offer_cents)) {
    throw new OfferError(`The vendor's minimum offer is ${formatAud(Number(listing.min_offer_cents))}`)
  }
  if (listing.buy_now_cents && amountCents >= Number(listing.buy_now_cents)) {
    throw new OfferError(`That's at or above the buy-now price of ${formatAud(Number(listing.buy_now_cents))}: use Buy now instead`)
  }
}

/**
 * A buyer's offer. If the vendor has an open counter in this conversation, the new offer
 * counters it (the counter is marked countered). Returns the offer id.
 */
export async function makeOffer(
  pool: Pool,
  user: Actor,
  listingId: string,
  input: { amountCents: number; message?: string | null; ttlHours?: number },
): Promise<string> {
  const amountCents = wholeDollars(input.amountCents, "an offer amount")
  const message = cleanMessage(input.message)
  await assertCanBuy(pool, user)
  return inTransaction(pool, async (client) => {
    const listing = await lockListing(client, listingId)
    if (listing.status !== "active") throw new OfferError("This horse is no longer for sale")
    if (!listing.accepts_offers) throw new OfferError("The vendor isn't taking offers on this horse; it's buy now only")
    if (listing.seller_id === user.id) throw new OfferError("You can't make an offer on your own horse")
    checkBuyerAmount(listing, amountCents)
    await expireInListing(client, listingId)

    const open = await client.query<{ id: string; from_party: string }>(
      `select id, from_party from private_offers where listing_id = $1 and buyer_id = $2 and status = 'pending' for update`,
      [listingId, user.id],
    )
    let parentId: string | null = null
    if (open.rowCount) {
      const o = open.rows[0]
      if (o.from_party === "buyer") throw new OfferError("You already have an open offer here; withdraw it first or wait for the vendor")
      await client.query(`update private_offers set status = 'countered', responded_at = now() where id = $1`, [o.id])
      parentId = o.id
    }
    const ins = await client.query<{ id: string }>(
      `insert into private_offers (listing_id, buyer_id, from_party, kind, amount_cents, message, parent_id, expires_at)
       values ($1, $2, 'buyer', $3, $4, $5, $6, now() + make_interval(hours => $7)) returning id`,
      [listingId, user.id, parentId ? "counter" : "offer", amountCents, message, parentId, ttlHours(input.ttlHours)],
    )
    const id = ins.rows[0].id
    await notify(client, {
      userId: listing.seller_id,
      kind: "offer_received",
      title: `${parentId ? "Counter-offer" : "Offer"} of ${formatAud(amountCents)} for ${label(listing.horse)}`,
      body: `${user.name} ${parentId ? "countered with" : "offered"} ${formatAud(amountCents)} for ${listing.horse}.${message ? ` Message: ${message}` : ""} Accept, decline or counter before it expires.`,
      link: sellerLink(listing.horse_id),
      dedupeKey: `offer_received:${id}`,
    })
    await audit(client, {
      actorId: user.id,
      action: parentId ? "offer.counter" : "offer.make",
      targetType: "private_listing",
      targetId: listingId,
      detail: { offerId: id, amountCents, parentId, from: "buyer" },
    })
    return id
  })
}

export type Response = { action: "accept" } | { action: "decline"; note?: string } | { action: "counter"; amountCents: number; message?: string; ttlHours?: number } | { action: "withdraw" }

/**
 * The other side accepts, declines or counters an open proposal; or its author withdraws it.
 * Accepting sells the horse.
 */
export async function respondToOffer(pool: Pool, user: Actor, offerId: string, r: Response): Promise<{ sold: boolean; expired?: boolean }> {
  if (r.action === "accept" || r.action === "counter") {
    // Accepting a vendor's counter is a purchase, so the buyer rules apply.
    const { rows } = await pool.query<{ buyer_id: string }>(`select buyer_id from private_offers where id = $1`, [offerId])
    if (rows[0]?.buyer_id === user.id) await assertCanBuy(pool, user)
  }
  return inTransaction(pool, async (client) => {
    const head = await client.query<{ listing_id: string }>(`select listing_id from private_offers where id = $1`, [offerId])
    if (!head.rowCount) throw new OfferError("Offer not found")
    const listing = await lockListing(client, head.rows[0].listing_id)
    const { rows } = await client.query<{ id: string; buyer_id: string; from_party: "buyer" | "seller"; amount_cents: string; status: string; expired: boolean }>(
      `select id, buyer_id, from_party, amount_cents, status, expires_at <= now() as expired from private_offers where id = $1 for update`,
      [offerId],
    )
    const offer = rows[0]
    const isSeller = listing.seller_id === user.id
    const isBuyer = offer.buyer_id === user.id
    if (!isSeller && !isBuyer) throw new OfferError("Offer not found")
    if (offer.status === "pending" && offer.expired) {
      await client.query(`update private_offers set status = 'expired', responded_at = now() where id = $1`, [offerId])
      await audit(client, { actorId: null, action: "offer.expire", targetType: "private_listing", targetId: listing.id, detail: { offerId } })
      // Committed so it stays expired; the caller tells the user.
      return { sold: false, expired: true }
    }
    if (offer.status !== "pending") throw new OfferError(`This offer is already ${offer.status}`)
    if (listing.status !== "active") throw new OfferError("This horse is no longer for sale")

    const author = offer.from_party === "buyer" ? offer.buyer_id : listing.seller_id
    const recipient = offer.from_party === "buyer" ? listing.seller_id : offer.buyer_id
    const amount = Number(offer.amount_cents)

    if (r.action === "withdraw") {
      if (user.id !== author) throw new OfferError("Only whoever made this offer can withdraw it")
      await client.query(`update private_offers set status = 'withdrawn', responded_at = now() where id = $1`, [offerId])
      await audit(client, { actorId: user.id, action: "offer.withdraw", targetType: "private_listing", targetId: listing.id, detail: { offerId } })
      await notify(client, {
        userId: recipient,
        kind: "offer_withdrawn",
        title: `Offer withdrawn on ${listing.horse}`,
        body: `The ${formatAud(amount)} ${offer.from_party === "buyer" ? "offer" : "counter-offer"} on ${listing.horse} was withdrawn.`,
        link: recipient === listing.seller_id ? sellerLink(listing.horse_id) : listingLink(listing.id),
        dedupeKey: `offer_withdrawn:${offerId}`,
      })
      return { sold: false }
    }

    if (user.id !== recipient) throw new OfferError("You're waiting on the other side to respond to this one")

    if (r.action === "decline") {
      const note = cleanMessage(r.note)
      await client.query(`update private_offers set status = 'declined', responded_at = now(), response_note = $2 where id = $1`, [offerId, note])
      await audit(client, { actorId: user.id, action: "offer.decline", targetType: "private_listing", targetId: listing.id, detail: { offerId, note } })
      await notify(client, {
        userId: author,
        kind: "offer_declined",
        title: `Your ${formatAud(amount)} offer on ${listing.horse} was declined`,
        body: `${note ? `Note: ${note}. ` : ""}You can make another offer while it's still for sale.`,
        link: author === listing.seller_id ? sellerLink(listing.horse_id) : listingLink(listing.id),
        dedupeKey: `offer_declined:${offerId}`,
      })
      return { sold: false }
    }

    if (r.action === "counter") {
      const counterCents = wholeDollars(r.amountCents, "a counter-offer amount")
      const message = cleanMessage(r.message)
      const from = isSeller ? "seller" : "buyer"
      if (from === "buyer") checkBuyerAmount(listing, counterCents)
      if (counterCents === amount) throw new OfferError("That's the same amount: accept it instead")
      await client.query(`update private_offers set status = 'countered', responded_at = now() where id = $1`, [offerId])
      const ins = await client.query<{ id: string }>(
        `insert into private_offers (listing_id, buyer_id, from_party, kind, amount_cents, message, parent_id, expires_at)
         values ($1, $2, $3, 'counter', $4, $5, $6, now() + make_interval(hours => $7)) returning id`,
        [listing.id, offer.buyer_id, from, counterCents, message, offerId, ttlHours(r.ttlHours)],
      )
      await audit(client, {
        actorId: user.id,
        action: "offer.counter",
        targetType: "private_listing",
        targetId: listing.id,
        detail: { offerId: ins.rows[0].id, parentId: offerId, amountCents: counterCents, from },
      })
      await notify(client, {
        userId: author,
        kind: "offer_countered",
        title: `Counter-offer of ${formatAud(counterCents)} on ${listing.horse}`,
        body: `${from === "seller" ? "The vendor" : user.name} countered your ${formatAud(amount)} with ${formatAud(counterCents)}.${message ? ` Message: ${message}` : ""} Accept, decline or counter before it expires.`,
        link: author === listing.seller_id ? sellerLink(listing.horse_id) : listingLink(listing.id),
        dedupeKey: `offer_countered:${ins.rows[0].id}`,
      })
      return { sold: false }
    }

    // Accept.
    await client.query(`update private_offers set status = 'accepted', responded_at = now() where id = $1`, [offerId])
    await recordSale(client, listing, { buyerId: offer.buyer_id, priceCents: amount, offerId, actorId: user.id, how: "offer" })
    return { sold: true }
  })
}

/** Buys at the buy-now price straight away. */
export async function buyNow(pool: Pool, user: Actor, listingId: string, expectedCents: number): Promise<void> {
  await assertCanBuy(pool, user)
  await inTransaction(pool, async (client) => {
    const listing = await lockListing(client, listingId)
    if (listing.status !== "active") throw new OfferError("Sorry, this horse has just been sold or withdrawn")
    if (!listing.buy_now_cents) throw new OfferError("This horse has no buy-now price; make an offer instead")
    if (listing.seller_id === user.id) throw new OfferError("You can't buy your own horse")
    const price = Number(listing.buy_now_cents)
    // The vendor may have changed the price since the buyer loaded the page.
    if (price !== expectedCents) throw new OfferError(`The buy-now price has changed to ${formatAud(price)}. Check it and try again.`)
    // The buyer's own open offer, if any, is superseded by the purchase.
    await client.query(
      `update private_offers set status = 'closed', responded_at = now(), response_note = 'Bought now instead'
        where listing_id = $1 and buyer_id = $2 and status = 'pending'`,
      [listingId, user.id],
    )
    const ins = await client.query<{ id: string }>(
      `insert into private_offers (listing_id, buyer_id, from_party, kind, amount_cents, status, expires_at, responded_at)
       values ($1, $2, 'buyer', 'buy_now', $3, 'accepted', now(), now()) returning id`,
      [listingId, user.id, price],
    )
    await recordSale(client, listing, { buyerId: user.id, priceCents: price, offerId: ins.rows[0].id, actorId: user.id, how: "buy_now" })
  })
}

/**
 * Marks the listing and horse sold, closes every other open offer and tells everyone.
 * TODO(settlement): open a settlement here once a payment provider is chosen.
 */
async function recordSale(
  client: PoolClient,
  listing: LockedListing,
  s: { buyerId: string; priceCents: number; offerId: string; actorId: string; how: "offer" | "buy_now" },
) {
  await client.query(
    `update private_listings set status = 'sold', buyer_id = $2, sold_price_cents = $3, sold_offer_id = $4, sold_at = now() where id = $1`,
    [listing.id, s.buyerId, s.priceCents, s.offerId],
  )
  await client.query(`update horses set status = 'sold' where id = $1`, [listing.horse_id])
  const closed = (await closeOpenOffers(client, listing.id, null, "The horse was sold")).filter((b) => b !== s.buyerId)
  const price = formatAud(s.priceCents)
  await notify(client, {
    userId: s.buyerId,
    kind: "private_bought",
    title: `You bought ${listing.horse} for ${price}`,
    body: `The sale of ${listing.horse} at ${price} is agreed. Payment through HarnessBid isn't connected yet: the vendor will contact you to arrange payment and the HarnessWeb transfer. Never pay into bank details sent by email or text without calling the vendor first.`,
    link: listingLink(listing.id),
    dedupeKey: `private_bought:${listing.id}`,
  })
  await notify(client, {
    userId: listing.seller_id,
    kind: "private_sold",
    title: `${listing.horse} sold for ${price}`,
    body: `${s.how === "buy_now" ? "A buyer used Buy now" : "You have an agreed offer"} at ${price}. Contact the buyer from the listing page to arrange payment and the HarnessWeb transfer; don't approve the transfer until you're paid.`,
    link: sellerLink(listing.horse_id),
    dedupeKey: `private_sold:${listing.id}`,
  })
  for (const buyerId of closed) {
    await notify(client, {
      userId: buyerId,
      kind: "offer_closed",
      title: `${listing.horse} has been sold`,
      body: `${listing.horse} sold to another buyer, so your open offer has closed.`,
      link: listingLink(listing.id),
      dedupeKey: `offer_closed:sold:${listing.id}:${buyerId}`,
    })
  }
  await audit(client, {
    actorId: s.actorId,
    action: s.how === "buy_now" ? "private.buy_now" : "offer.accept",
    targetType: "private_listing",
    targetId: listing.id,
    detail: { offerId: s.offerId, buyerId: s.buyerId, priceCents: s.priceCents, offersClosed: closed.length, settlement: "todo: payment not connected" },
  })
}

async function expireInListing(client: PoolClient, listingId: string) {
  await client.query(`update private_offers set status = 'expired', responded_at = now() where listing_id = $1 and status = 'pending' and expires_at <= now()`, [listingId])
}

/** Worker step: expires lapsed proposals and tells both sides. Returns how many expired. */
export async function expireOffers(pool: Pool, batch = 200): Promise<number> {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ id: string; listing_id: string; buyer_id: string; from_party: string; amount_cents: string; horse: string; horse_id: string; seller_id: string }>(
      `with due as (
         select id from private_offers where status = 'pending' and expires_at <= now() order by expires_at limit $1 for update skip locked
       )
       update private_offers o set status = 'expired', responded_at = now() from due, private_listings p, horses h
        where o.id = due.id and p.id = o.listing_id and h.id = p.horse_id
        returning o.id, o.listing_id, o.buyer_id, o.from_party, o.amount_cents, h.name as horse, h.id as horse_id, p.seller_id`,
      [batch],
    )
    for (const o of rows) {
      const amount = formatAud(Number(o.amount_cents))
      for (const [userId, link] of [
        [o.buyer_id, listingLink(o.listing_id)],
        [o.seller_id, sellerLink(o.horse_id)],
      ] as const) {
        await notify(client, {
          userId,
          kind: "offer_expired",
          title: `The ${amount} ${o.from_party === "buyer" ? "offer" : "counter-offer"} on ${o.horse} expired`,
          body: `Nobody responded in time, so it has lapsed. A new offer can be made while the horse is for sale.`,
          link,
          email: false,
          dedupeKey: `offer_expired:${o.id}:${userId}`,
        })
      }
      await audit(client, { actorId: null, action: "offer.expire", targetType: "private_listing", targetId: o.listing_id, detail: { offerId: o.id } })
    }
    return rows.length
  })
}

// ---------------------------------------------------------------------------
// Reading

export interface ListingCard {
  id: string
  horseId: string
  name: string
  pedigree: string | null
  sex: string
  foaledYear: number | null
  location: string | null
  image: string
  seller: string
  sellerSlug: string
  verified: boolean
  buyNowCents: number | null
  acceptsOffers: boolean
  minOfferCents: number | null
  listedAt: Date
}

const CARD_SELECT = `
  select p.id, p.horse_id, h.name, h.sire, h.dam, h.sex, h.foaled_year, h.location_text,
         s.display_name as seller, s.slug as seller_slug, s.verification_status,
         p.buy_now_cents, p.accepts_offers, p.min_offer_cents, p.created_at, p.status,
         (select storage_key from horse_media m where m.horse_id = h.id and m.kind = 'photo' order by m.is_primary desc, m.position limit 1) as image_key
    from private_listings p
    join horses h on h.id = p.horse_id
    join seller_accounts s on s.id = h.seller_account_id`

type CardRow = {
  id: string
  horse_id: string
  name: string
  sire: string | null
  dam: string | null
  sex: string
  foaled_year: number | null
  location_text: string | null
  seller: string
  seller_slug: string
  verification_status: string
  buy_now_cents: string | null
  accepts_offers: boolean
  min_offer_cents: string | null
  created_at: Date
  status: string
  image_key: string | null
}

function toCard(r: CardRow): ListingCard {
  return {
    id: r.id,
    horseId: r.horse_id,
    name: r.name,
    pedigree: r.sire && r.dam ? `${r.sire} x ${r.dam}` : null,
    sex: r.sex,
    foaledYear: r.foaled_year,
    location: r.location_text,
    image: mediaUrl(r.image_key),
    seller: r.seller,
    sellerSlug: r.seller_slug,
    verified: r.verification_status === "verified",
    buyNowCents: r.buy_now_cents === null ? null : Number(r.buy_now_cents),
    acceptsOffers: r.accepts_offers,
    minOfferCents: r.min_offer_cents === null ? null : Number(r.min_offer_cents),
    listedAt: r.created_at,
  }
}

export async function activeListings(pool: Pool, limit = 60): Promise<ListingCard[]> {
  const { rows } = await pool.query<CardRow>(`${CARD_SELECT} where p.status = 'active' order by p.created_at desc limit $1`, [limit])
  return rows.map(toCard)
}

export interface OfferView {
  id: string
  buyerId: string
  buyerName: string
  fromParty: "buyer" | "seller"
  kind: "offer" | "counter" | "buy_now"
  amountCents: number
  message: string | null
  status: string
  expiresAt: Date
  createdAt: Date
  responseNote: string | null
}

async function offers(db: Db, where: string, params: unknown[]): Promise<OfferView[]> {
  const { rows } = await db.query<{
    id: string
    buyer_id: string
    buyer_name: string
    from_party: OfferView["fromParty"]
    kind: OfferView["kind"]
    amount_cents: string
    message: string | null
    status: string
    expires_at: Date
    created_at: Date
    response_note: string | null
    expired: boolean
  }>(
    `select o.id, o.buyer_id, u.name as buyer_name, o.from_party, o.kind, o.amount_cents, o.message, o.status, o.expires_at, o.created_at,
            o.response_note, (o.status = 'pending' and o.expires_at <= now()) as expired
       from private_offers o join "user" u on u.id = o.buyer_id where ${where} order by o.id`,
    params,
  )
  return rows.map((r) => ({
    id: r.id,
    buyerId: r.buyer_id,
    buyerName: r.buyer_name,
    fromParty: r.from_party,
    kind: r.kind,
    amountCents: Number(r.amount_cents),
    message: r.message,
    // Shown as expired straight away, even before the worker marks it.
    status: r.expired ? "expired" : r.status,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    responseNote: r.response_note,
  }))
}

export interface ListingDetail extends ListingCard {
  status: "active" | "sold" | "withdrawn"
  sellerId: string
  description: string | null
  details: Array<[string, string]>
  images: string[]
  soldPriceCents: number | null
  buyerId: string | null
  /** The viewer's conversation with the vendor (buyers only). */
  thread: OfferView[]
}

export async function listingDetail(pool: Pool, listingId: string, viewerId: string | null): Promise<ListingDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(listingId)) return null
  const { rows } = await pool.query<CardRow & { seller_id: string; description: string | null; colour: string | null; dam_sire: string | null; best_mile: string | null; race_record: string | null; sold_price_cents: string | null; buyer_id: string | null }>(
    `select x.*, p2.seller_id, h.description, h.colour, h.dam_sire, h.best_mile, h.race_record, p2.sold_price_cents, p2.buyer_id
       from (${CARD_SELECT} where p.id = $1) x
       join private_listings p2 on p2.id = x.id
       join horses h on h.id = x.horse_id`,
    [listingId],
  )
  const r = rows[0]
  if (!r) return null
  const media = await pool.query<{ storage_key: string }>(
    `select storage_key from horse_media where horse_id = $1 and kind = 'photo' order by is_primary desc, position`,
    [r.horse_id],
  )
  const details: Array<[string, string]> = (
    [
      ["Sex", r.sex],
      ["Foaled", r.foaled_year ? String(r.foaled_year) : null],
      ["Colour", r.colour],
      ["Sire", r.sire],
      ["Dam", r.dam],
      ["Dam sire", r.dam_sire],
      ["Best mile", r.best_mile],
      ["Race record", r.race_record],
      ["Location", r.location_text],
    ] as Array<[string, string | null]>
  ).filter((d): d is [string, string] => Boolean(d[1]))
  const card = toCard(r)
  return {
    ...card,
    status: r.status as ListingDetail["status"],
    sellerId: r.seller_id,
    description: r.description,
    details,
    images: media.rows.length ? media.rows.map((m) => mediaUrl(m.storage_key)) : [card.image],
    soldPriceCents: r.sold_price_cents === null ? null : Number(r.sold_price_cents),
    buyerId: r.buyer_id,
    thread: viewerId && viewerId !== r.seller_id ? await offers(pool, `o.listing_id = $1 and o.buyer_id = $2`, [listingId, viewerId]) : [],
  }
}

export interface SellerListing {
  id: string
  status: "active" | "sold" | "withdrawn"
  buyNowCents: number | null
  acceptsOffers: boolean
  minOfferCents: number | null
  soldPriceCents: number | null
  buyer: { name: string; email: string } | null
  /** Offers grouped by buyer, newest conversation first. */
  conversations: Array<{ buyerId: string; buyerName: string; offers: OfferView[] }>
}

/** The vendor's view: the horse's latest private listing and every conversation on it. */
export async function sellerListing(pool: Pool, horseId: string): Promise<SellerListing | null> {
  const { rows } = await pool.query<{ id: string; status: SellerListing["status"]; buy_now_cents: string | null; accepts_offers: boolean; min_offer_cents: string | null; sold_price_cents: string | null; buyer_name: string | null; buyer_email: string | null }>(
    `select p.id, p.status, p.buy_now_cents, p.accepts_offers, p.min_offer_cents, p.sold_price_cents, u.name as buyer_name, u.email as buyer_email
       from private_listings p left join "user" u on u.id = p.buyer_id
      where p.horse_id = $1 and p.status <> 'withdrawn' order by p.created_at desc limit 1`,
    [horseId],
  )
  const p = rows[0]
  if (!p) return null
  const all = await offers(pool, `o.listing_id = $1`, [p.id])
  const byBuyer = new Map<string, OfferView[]>()
  for (const o of all) byBuyer.set(o.buyerId, [...(byBuyer.get(o.buyerId) ?? []), o])
  return {
    id: p.id,
    status: p.status,
    buyNowCents: p.buy_now_cents === null ? null : Number(p.buy_now_cents),
    acceptsOffers: p.accepts_offers,
    minOfferCents: p.min_offer_cents === null ? null : Number(p.min_offer_cents),
    soldPriceCents: p.sold_price_cents === null ? null : Number(p.sold_price_cents),
    // The vendor needs to reach the buyer to arrange payment (no payment provider yet).
    buyer: p.status === "sold" && p.buyer_name ? { name: p.buyer_name, email: p.buyer_email ?? "" } : null,
    conversations: [...byBuyer.entries()]
      .map(([buyerId, list]) => ({ buyerId, buyerName: list[0].buyerName, offers: list }))
      .sort((a, b) => Number(b.offers[b.offers.length - 1].id) - Number(a.offers[a.offers.length - 1].id)),
  }
}

export interface MyOffer {
  listingId: string
  horse: string
  listingStatus: string
  latest: OfferView
  soldToYou: boolean
}

/** A buyer's conversations: the latest proposal on each listing they've made offers on. */
export async function offersByBuyer(pool: Pool, userId: string): Promise<MyOffer[]> {
  const latest = await offers(
    pool,
    `o.id in (select max(id) from private_offers where buyer_id = $1 group by listing_id)`,
    [userId],
  )
  if (!latest.length) return []
  const { rows } = await pool.query<{ offer_id: string; listing_id: string; horse: string; status: string; buyer_id: string | null }>(
    `select o.id as offer_id, p.id as listing_id, h.name as horse, p.status, p.buyer_id
       from private_offers o join private_listings p on p.id = o.listing_id join horses h on h.id = p.horse_id
      where o.id = any($1::bigint[])`,
    [latest.map((o) => o.id)],
  )
  const meta = new Map(rows.map((r) => [r.offer_id, r]))
  return latest
    .map((o) => {
      const m = meta.get(o.id)!
      return { listingId: m.listing_id, horse: m.horse, listingStatus: m.status, latest: o, soldToYou: m.buyer_id === userId }
    })
    .reverse()
}

/** The vendor's horses with open offers waiting on them. */
export async function offersAwaitingSeller(pool: Pool, userId: string): Promise<Array<{ horseId: string; horse: string; count: number }>> {
  const { rows } = await pool.query<{ horse_id: string; horse: string; n: number }>(
    `select h.id as horse_id, h.name as horse, count(*)::int as n
       from private_offers o join private_listings p on p.id = o.listing_id join horses h on h.id = p.horse_id
      where p.seller_id = $1 and p.status = 'active' and o.status = 'pending' and o.from_party = 'buyer' and o.expires_at > now()
      group by h.id, h.name order by h.name`,
    [userId],
  )
  return rows.map((r) => ({ horseId: r.horse_id, horse: r.horse, count: r.n }))
}
