/**
 * Public catalogue reads (server-side, Postgres). Replaces the old prototype's queries
 * and returns the same shapes the existing page components use. Money in these view
 * models is whole dollars (AUD) for display; the engine itself works in cents.
 */
import { minimumNextBid, reserveMet } from "@/lib/auction/engine"
import { WATCHDOG_ACTOR_ID } from "@/lib/auction/types"
import { incrementAt } from "@/lib/auction/increments"
import type { LotState } from "@/lib/auction/types"
import { getPool, hasDatabase } from "@/lib/db/pool"
import { mediaUrl } from "@/lib/storage"

export type QueryResult<T> = { data: T; error: string | null; configured: boolean }

export type MarketplaceCategory = { id: string; name: string; href: string; count: number }

export type MarketplaceCard = {
  id: string
  title: string
  price: number
  image: string
  location: string
  condition: string
  category: string
  seller: string
  verified: boolean
  featured: boolean
  shipping: boolean
  createdAt: string
}

export type HorseAuctionCard = {
  id: string
  listingId: string
  title: string
  name: string
  description: string
  currentBid: number
  image: string
  location: string
  seller: string
  verified: boolean
  bids: number
  endTime: string
  lotNumber?: number
}

type SellerSummary = {
  sellerSlug: string
  sellerAvatar: string
  sellerMemberSince: string
  sellerTotalListings: number
  sellerRating: number
  sellerReviews: number
  sellerResponseTime: string
  sellerEnterprise: boolean
}

export type MarketplaceDetail = MarketplaceCard &
  SellerSummary & {
    description: string
    images: string[]
    shippingDomestic: number | null
    shippingInternational: string | null
    specs: Array<{ label: string; value: string }>
    views: number
    watchers: number
  }

export type LiveLot = {
  lotId: string
  lotNumber: number
  status: LotState["status"]
  outcome: LotState["outcome"]
  seq: number
  opensAt: number
  closesAt: number
  priceCents: number | null
  startCents: number
  minimumNextBidCents: number
  reserveMet: boolean | null
  bidCount: number
  softCloseMs: number
  pausedByPlatform: boolean
}

export type HorseAuctionDetail = HorseAuctionCard &
  SellerSummary & {
    listingSlug: string
    endsAt: string
    description: string
    images: string[]
    startingBid: number
    reservePrice: number | null
    reserveMet: boolean
    nextMinimumBid: number
    bidIncrement: number
    category: string
    watchers: number
    views: number
    specs: Array<{ label: string; value: string }>
    sale: { id: string; slug: string; name: string; conditions: string | null }
    /** Null until the sale is published and the lot exists in the engine. */
    live: LiveLot | null
    documents: Array<{ id: string; title: string; kind: string }>
  }

export type SellerSaleEvent = {
  id: string
  slug: string
  name: string
  description: string
  status: string
  eventType: string
  image: string
  startsAt: string | null
  endsAt: string | null
  firstCloseAt: string | null
  lotCount: number
}

export type SellerStorefront = {
  seller: {
    id: string
    name: string
    slug: string
    bio: string
    logo: string
    website: string | null
    location: string
    verified: boolean
    accountType: string
    responseTime: string
    rating: number
    reviewCount: number
    totalSales: number
    totalListings: number
    memberSince: string
  }
  enterprise: { id: string; tradingName: string; legalName: string; tier: string; featured: boolean } | null
  saleEvents: SellerSaleEvent[]
  marketplaceListings: MarketplaceCard[]
  horseAuctions: HorseAuctionCard[]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function run<T>(empty: T, fn: () => Promise<T>): Promise<QueryResult<T>> {
  if (!hasDatabase()) return { data: empty, error: "DATABASE_URL is not configured.", configured: false }
  try {
    return { data: await fn(), error: null, configured: true }
  } catch (error) {
    console.error("catalogue query failed", error)
    return { data: empty, error: "Could not load this right now.", configured: true }
  }
}

const dollars = (cents: number | string | null | undefined) => Math.round(Number(cents ?? 0) / 100)

function timeAgo(value: Date | string | null) {
  if (!value) return "Recently listed"
  const days = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 86_400_000))
  if (days === 0) return "Today"
  if (days === 1) return "1 day ago"
  return `${days} days ago`
}

export function timeLeft(closesAtMs: number) {
  const ms = closesAtMs - Date.now()
  if (ms <= 0) return "Closed"
  const days = Math.floor(ms / 86_400_000)
  const hours = Math.floor((ms % 86_400_000) / 3_600_000)
  const minutes = Math.floor((ms % 3_600_000) / 60_000)
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${Math.max(1, minutes)}m`
}

function specList(value: unknown): Array<{ label: string; value: string }> {
  if (!Array.isArray(value)) return []
  return value
    .filter((v): v is { label: unknown; value: unknown } => Boolean(v && typeof v === "object"))
    .map((v) => ({ label: String(v.label ?? ""), value: String(v.value ?? "") }))
    .filter((v) => v.label && v.value)
}

const SEX_LABEL: Record<string, string> = { colt: "Colt", filly: "Filly", gelding: "Gelding", mare: "Mare", stallion: "Stallion" }

// ---------------------------------------------------------------------------
// Horse auctions (lots)

const LOT_SELECT = `
  select l.id, l.lot_number, l.start_cents, l.reserve_cents,
         h.id as horse_id, h.slug as horse_slug, h.name, h.sex, h.foaled_year, h.colour, h.sire, h.dam, h.dam_sire,
         h.best_mile, h.race_record, h.description, h.location_text, h.specs, h.view_count,
         c.name as category_name,
         s.id as seller_id, s.slug as seller_slug, s.display_name, s.verification_status, s.logo_key, s.account_type,
         s.response_time_label, s.created_at as seller_created_at,
         (select count(*) from horses h2 where h2.seller_account_id = s.id and h2.status = 'published')::int as seller_listings,
         se.id as sale_id, se.slug as sale_slug, se.name as sale_name, se.conditions, se.opens_at, se.first_close_at,
         e.state,
         (select storage_key from horse_media m where m.horse_id = h.id and m.kind = 'photo'
            order by m.is_primary desc, m.position limit 1) as image_key,
         (select count(*) from watchlist w where w.lot_id = l.id)::int as watchers
    from lots l
    join horses h on h.id = l.horse_id
    join seller_accounts s on s.id = h.seller_account_id
    join sale_events se on se.id = l.sale_event_id
    left join categories c on c.id = h.category_id
    left join engine_lots e on e.lot_id = l.id`

type LotRow = {
  id: string
  lot_number: number
  start_cents: string
  reserve_cents: string | null
  horse_id: string
  horse_slug: string
  name: string
  sex: string
  foaled_year: number | null
  colour: string | null
  sire: string | null
  dam: string | null
  dam_sire: string | null
  best_mile: string | null
  race_record: string | null
  description: string | null
  location_text: string | null
  specs: unknown
  view_count: number
  category_name: string | null
  seller_id: string
  seller_slug: string
  display_name: string
  verification_status: string
  logo_key: string | null
  account_type: string
  response_time_label: string | null
  seller_created_at: Date
  seller_listings: number
  sale_id: string
  sale_slug: string
  sale_name: string
  conditions: string | null
  opens_at: Date | null
  first_close_at: Date | null
  state: LotState | null
  image_key: string | null
  watchers: number
}

function lotTitle(r: LotRow) {
  const pedigree = r.sire && r.dam ? `${r.sire} x ${r.dam}` : null
  return pedigree ? `${r.name} - ${pedigree}` : r.name
}

function lotCloses(r: LotRow): number {
  return r.state?.closesAt ?? (r.first_close_at ? new Date(r.first_close_at).getTime() : Date.now())
}

function toCard(r: LotRow): HorseAuctionCard {
  const priceCents = r.state?.priceCents ?? Number(r.start_cents)
  const closed = r.state?.status === "closed"
  return {
    id: r.id,
    listingId: r.horse_slug,
    title: lotTitle(r),
    name: r.name,
    description: r.description?.slice(0, 220) ?? "Standardbred offered by online auction.",
    currentBid: dollars(priceCents),
    image: mediaUrl(r.image_key),
    location: r.location_text ?? "Location on request",
    seller: r.display_name,
    verified: r.verification_status === "verified",
    bids: r.state?.bidCount ?? 0,
    lotNumber: r.lot_number,
    endTime: closed ? "Closed" : r.state?.status === "scheduled" || !r.state ? `Lot ${r.lot_number}` : timeLeft(lotCloses(r)),
  }
}

function sellerSummary(r: { seller_slug: string; logo_key: string | null; seller_created_at: Date; seller_listings: number; response_time_label: string | null; account_type: string }): SellerSummary {
  return {
    sellerSlug: r.seller_slug,
    sellerAvatar: mediaUrl(r.logo_key, "/placeholder-user.jpg"),
    sellerMemberSince: new Date(r.seller_created_at).getFullYear().toString(),
    sellerTotalListings: r.seller_listings,
    sellerRating: 0,
    sellerReviews: 0,
    sellerResponseTime: r.response_time_label ?? "Contact seller",
    sellerEnterprise: r.account_type === "enterprise",
  }
}

export function liveLot(r: { id: string; lot_number: number; start_cents: string; state: LotState | null }): LiveLot | null {
  const s = r.state
  if (!s) return null
  return {
    lotId: r.id,
    lotNumber: r.lot_number,
    status: s.status,
    outcome: s.outcome,
    seq: s.lastSeq,
    opensAt: s.opensAt,
    closesAt: s.closesAt,
    priceCents: s.priceCents,
    startCents: Number(r.start_cents),
    minimumNextBidCents: minimumNextBid(s),
    reserveMet: s.config.reserveCents === null ? null : reserveMet(s),
    bidCount: s.bidCount,
    softCloseMs: s.config.softCloseMs,
    pausedByPlatform: s.status === "paused" && s.pausedBy === WATCHDOG_ACTOR_ID,
  }
}

const PUBLIC_LOT = `se.status in ('scheduled', 'live', 'closed') and l.status = 'scheduled' and h.status in ('published', 'sold')`

export async function getHorseAuctions(limit = 24): Promise<QueryResult<HorseAuctionCard[]>> {
  return run([], async () => {
    const { rows } = await getPool().query<LotRow>(
      `${LOT_SELECT}
        where ${PUBLIC_LOT} and coalesce(e.state->>'status', 'scheduled') <> 'closed'
        order by coalesce((e.state->>'closesAt')::bigint, (extract(epoch from se.first_close_at) * 1000)::bigint), l.lot_number
        limit $1`,
      [limit],
    )
    return rows.map(toCard)
  })
}

export async function getSaleLots(saleId: string): Promise<HorseAuctionCard[]> {
  const { rows } = await getPool().query<LotRow>(`${LOT_SELECT} where l.sale_event_id = $1 and ${PUBLIC_LOT} order by l.lot_number`, [saleId])
  return rows.map(toCard)
}

export type WatchedLot = HorseAuctionCard & { saleName: string; saleSlug: string; status: LotState["status"] | "scheduled" }

/** Lots the user watches, soonest to close first; finished lots last. */
export async function getWatchedLots(userId: string): Promise<WatchedLot[]> {
  const { rows } = await getPool().query<LotRow & { watched_at: Date }>(
    `select * from (${LOT_SELECT} join watchlist wl on wl.lot_id = l.id and wl.user_id = $1) x
      order by (x.state->>'status') in ('closed', 'withdrawn'), (x.state->>'closesAt')::bigint nulls last`,
    [userId],
  )
  return rows.map((r) => ({ ...toCard(r), saleName: r.sale_name, saleSlug: r.sale_slug, status: r.state?.status ?? "scheduled" }))
}

export async function getHorseAuction(identifier: string): Promise<QueryResult<HorseAuctionDetail | null>> {
  return run(null, async () => {
    const where = UUID.test(identifier) ? `l.id = $1` : `h.slug = $1`
    const { rows } = await getPool().query<LotRow>(`${LOT_SELECT} where ${where} and ${PUBLIC_LOT} order by se.first_close_at desc limit 1`, [identifier])
    const r = rows[0]
    if (!r) return null
    const [media, docs] = await Promise.all([
      getPool().query<{ storage_key: string }>(
        `select storage_key from horse_media where horse_id = $1 and kind = 'photo' order by is_primary desc, position`,
        [r.horse_id],
      ),
      getPool().query<{ id: string; title: string; kind: string }>(
        `select id, title, kind from horse_documents where horse_id = $1 order by created_at`,
        [r.horse_id],
      ),
    ])
    const card = toCard(r)
    const live = liveLot(r)
    const priceCents = r.state?.priceCents ?? null
    const nextCents = live?.minimumNextBidCents ?? Number(r.start_cents)
    const specs = specList(r.specs)
    const age = r.foaled_year ? `${new Date().getFullYear() - r.foaled_year} (foaled ${r.foaled_year})` : "On request"
    return {
      ...card,
      ...sellerSummary(r),
      listingSlug: r.horse_slug,
      endsAt: new Date(lotCloses(r)).toISOString(),
      description: r.description ?? card.description,
      images: media.rows.length ? media.rows.map((m) => mediaUrl(m.storage_key)) : [card.image],
      startingBid: dollars(r.start_cents),
      // Never reveal the reserve amount publicly; the UI only shows met / not met.
      reservePrice: null,
      reserveMet: live?.reserveMet ?? false,
      nextMinimumBid: dollars(nextCents),
      bidIncrement: dollars(incrementAt(r.state?.config.increments ?? [{ upToCents: null, incrementCents: 250_00 }], priceCents ?? Number(r.start_cents))),
      category: r.category_name ?? "Horse auction",
      watchers: r.watchers,
      views: r.view_count,
      specs: specs.length
        ? specs
        : [
            { label: "Sex", value: SEX_LABEL[r.sex] ?? r.sex },
            { label: "Age", value: age },
            { label: "Colour", value: r.colour ?? "On request" },
            { label: "Sire", value: r.sire ?? "On request" },
            { label: "Dam", value: r.dam ?? "On request" },
            { label: "Dam sire", value: r.dam_sire ?? "On request" },
            { label: "Best mile", value: r.best_mile ?? "Unraced" },
            ...(r.race_record ? [{ label: "Race record", value: r.race_record }] : []),
          ],
      sale: { id: r.sale_id, slug: r.sale_slug, name: r.sale_name, conditions: r.conditions },
      live,
      documents: docs.rows,
    }
  })
}

// ---------------------------------------------------------------------------
// Sale events

type SaleRow = {
  id: string
  slug: string
  name: string
  description: string | null
  status: string
  hero_image_key: string | null
  opens_at: Date | null
  first_close_at: Date | null
  lot_count: number
  last_close_ms: string | null
}

const SALE_SELECT = `
  select se.id, se.slug, se.name, se.description, se.status, se.hero_image_key, se.opens_at, se.first_close_at,
         (select count(*) from lots l where l.sale_event_id = se.id and l.status = 'scheduled')::int as lot_count,
         (select max((e.state->>'closesAt')::bigint) from engine_lots e where e.sale_event_id = se.id)::text as last_close_ms
    from sale_events se`

function toSaleEvent(r: SaleRow): SellerSaleEvent {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description ?? `${r.lot_count} lots offered by timed online auction.`,
    status: r.status,
    eventType: "timed auction",
    image: mediaUrl(r.hero_image_key),
    startsAt: r.opens_at ? new Date(r.opens_at).toISOString() : null,
    endsAt: r.last_close_ms ? new Date(Number(r.last_close_ms)).toISOString() : r.first_close_at ? new Date(r.first_close_at).toISOString() : null,
    firstCloseAt: r.first_close_at ? new Date(r.first_close_at).toISOString() : null,
    lotCount: r.lot_count,
  }
}

export async function getSaleEvents(limit = 24): Promise<QueryResult<SellerSaleEvent[]>> {
  return run([], async () => {
    const { rows } = await getPool().query<SaleRow>(
      `${SALE_SELECT} where se.status in ('scheduled', 'live', 'closed') order by se.status = 'closed', se.opens_at limit $1`,
      [limit],
    )
    return rows.map(toSaleEvent)
  })
}

export type SaleCatalogue = SellerSaleEvent & {
  conditions: string | null
  firstCloseAt: string | null
  closeGapSeconds: number
  softCloseSeconds: number
  lots: HorseAuctionCard[]
}

export async function getSaleCatalogue(slug: string): Promise<QueryResult<SaleCatalogue | null>> {
  return run(null, async () => {
    const { rows } = await getPool().query<SaleRow & { conditions: string | null; close_gap_seconds: number; soft_close_seconds: number }>(
      `select x.*, se.conditions, se.close_gap_seconds, se.soft_close_seconds
         from (${SALE_SELECT} where se.slug = $1 and se.status in ('scheduled', 'live', 'closed')) x
         join sale_events se on se.id = x.id`,
      [slug],
    )
    const r = rows[0]
    if (!r) return null
    return {
      ...toSaleEvent(r),
      conditions: r.conditions,
      firstCloseAt: r.first_close_at ? new Date(r.first_close_at).toISOString() : null,
      closeGapSeconds: r.close_gap_seconds,
      softCloseSeconds: r.soft_close_seconds,
      lots: await getSaleLots(r.id),
    }
  })
}

// ---------------------------------------------------------------------------
// Equipment marketplace

type MarketRow = {
  id: string
  slug: string
  title: string
  description: string | null
  price_cents: string
  condition: string
  location_text: string | null
  shipping_available: boolean
  image_keys: string[]
  specs: unknown
  published_at: Date | null
  created_at: Date
  category_name: string | null
  seller_slug: string
  display_name: string
  verification_status: string
  logo_key: string | null
  account_type: string
  response_time_label: string | null
  seller_created_at: Date
  seller_listings: number
}

const MARKET_SELECT = `
  select m.*, c.name as category_name, s.slug as seller_slug, s.display_name, s.verification_status, s.logo_key,
         s.account_type, s.response_time_label, s.created_at as seller_created_at,
         (select count(*) from marketplace_listings m2 where m2.seller_account_id = s.id and m2.status = 'published')::int as seller_listings
    from marketplace_listings m
    join seller_accounts s on s.id = m.seller_account_id
    left join categories c on c.id = m.category_id`

function toMarketCard(r: MarketRow): MarketplaceCard {
  return {
    id: r.slug,
    title: r.title,
    price: dollars(r.price_cents),
    image: mediaUrl(r.image_keys[0]),
    location: r.location_text ?? "Location on request",
    condition: r.condition === "not_applicable" ? "N/A" : r.condition.replace(/_/g, " "),
    category: r.category_name ?? "Marketplace",
    seller: r.display_name,
    verified: r.verification_status === "verified",
    featured: false,
    shipping: r.shipping_available,
    createdAt: timeAgo(r.published_at ?? r.created_at),
  }
}

export async function getMarketplaceCategories(): Promise<QueryResult<MarketplaceCategory[]>> {
  return run([], async () => {
    const { rows } = await getPool().query<{ slug: string; name: string; n: number }>(
      `select c.slug, c.name, (select count(*) from marketplace_listings m where m.category_id = c.id and m.status = 'published')::int as n
         from categories c where c.category_type = 'marketplace' and c.is_active order by c.sort_order`,
    )
    return rows.map((c) => ({ id: c.slug, name: c.name, href: `/marketplace?category=${c.slug}`, count: c.n }))
  })
}

export async function getMarketplaceListings(limit = 12): Promise<QueryResult<MarketplaceCard[]>> {
  return run([], async () => {
    const { rows } = await getPool().query<MarketRow>(
      `${MARKET_SELECT} where m.status in ('published', 'sold') order by m.published_at desc nulls last limit $1`,
      [limit],
    )
    return rows.map(toMarketCard)
  })
}

export async function getMarketplaceListing(identifier: string): Promise<QueryResult<MarketplaceDetail | null>> {
  return run(null, async () => {
    const { rows } = await getPool().query<MarketRow>(
      `${MARKET_SELECT} where (m.slug = $1 or m.id::text = $1) and m.status in ('published', 'sold') limit 1`,
      [identifier],
    )
    const r = rows[0]
    if (!r) return null
    const card = toMarketCard(r)
    return {
      ...card,
      ...sellerSummary(r),
      description: r.description ?? "",
      images: r.image_keys.length ? r.image_keys.map((k) => mediaUrl(k)) : [card.image],
      shippingDomestic: null,
      shippingInternational: null,
      specs: specList(r.specs),
      views: 0,
      watchers: 0,
    }
  })
}

// ---------------------------------------------------------------------------
// Seller storefront

export async function getSellerStorefront(slug: string): Promise<QueryResult<SellerStorefront | null>> {
  return run(null, async () => {
    const { rows } = await getPool().query<{
      id: string
      slug: string
      display_name: string
      bio: string | null
      logo_key: string | null
      website_url: string | null
      location_text: string | null
      verification_status: string
      account_type: string
      response_time_label: string | null
      created_at: Date
      listings: number
      sold: number
    }>(
      `select s.*,
              (select count(*) from horses h where h.seller_account_id = s.id and h.status = 'published')::int as listings,
              (select count(*) from horses h where h.seller_account_id = s.id and h.status = 'sold')::int as sold
         from seller_accounts s where s.slug = $1 and s.verification_status <> 'rejected'`,
      [slug],
    )
    const s = rows[0]
    if (!s) return null
    const [lots, market, sales] = await Promise.all([
      getPool().query<LotRow>(`${LOT_SELECT} where s.id = $1 and ${PUBLIC_LOT} order by l.created_at desc limit 8`, [s.id]),
      getPool().query<MarketRow>(`${MARKET_SELECT} where s.id = $1 and m.status = 'published' order by m.published_at desc limit 8`, [s.id]),
      getPool().query<SaleRow>(
        `${SALE_SELECT} where se.status in ('scheduled', 'live', 'closed')
            and exists (select 1 from lots l join horses h on h.id = l.horse_id where l.sale_event_id = se.id and h.seller_account_id = $1)
          order by se.opens_at desc limit 6`,
        [s.id],
      ),
    ])
    return {
      seller: {
        id: s.id,
        name: s.display_name,
        slug: s.slug,
        bio: s.bio ?? "HarnessBid vendor.",
        logo: mediaUrl(s.logo_key, "/placeholder-user.jpg"),
        website: s.website_url,
        location: s.location_text ?? "Australia",
        verified: s.verification_status === "verified",
        accountType: s.account_type,
        responseTime: s.response_time_label ?? "Contact seller",
        rating: 0,
        reviewCount: 0,
        totalSales: s.sold,
        totalListings: s.listings,
        memberSince: new Date(s.created_at).getFullYear().toString(),
      },
      enterprise: null,
      saleEvents: sales.rows.map(toSaleEvent),
      marketplaceListings: market.rows.map(toMarketCard),
      horseAuctions: lots.rows.map(toCard),
    }
  })
}
