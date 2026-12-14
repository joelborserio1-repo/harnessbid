/**
 * HarnessBid fee schedule (facilitator model, "Option A"): buyers pay vendors directly,
 * so every fee here is HarnessBid's own charge to the vendor. Buyers pay nothing.
 *
 * All amounts are integer cents, GST inclusive. See the strategy doc's
 * "Pricing recommendation" for the reasoning and the competitor comparison.
 */

export const FEES = {
  /** Unlimited classified listings for 12 months (free for founding members until 31 Dec 2027). */
  classifiedsYearCents: 4_900,
  /** Featured listing: 14 days, Harnesslink homepage and newsletter placement. */
  featuredCents: 1_500,
  /** Bump a listing back to the top. */
  bumpCents: 500,
  /** Seller-run auction: the vendor sets the dates and reserve. No commission. */
  sellerAuctionCents: 14_900,
  /** Entry into a catalogued HarnessBid sale (free for founding vendors in the first 12 months). */
  catalogueEntryCents: 16_500,
} as const

export const FOUNDING_CLASSIFIEDS_FREE_UNTIL = "2027-12-31"

export interface SuccessFeeTier {
  /** Sale prices below this (exclusive) use this tier; null = no upper limit. */
  belowCents: number | null
  feeCents: number
}

/** Charged on sold lots only, in catalogued sales. Nothing on passed-in lots. */
export const SUCCESS_FEE_TIERS: readonly SuccessFeeTier[] = [
  { belowCents: 5_000_00, feeCents: 149_00 },
  { belowCents: 20_000_00, feeCents: 395_00 },
  { belowCents: 50_000_00, feeCents: 895_00 },
  { belowCents: null, feeCents: 1_495_00 },
]

export function successFeeCents(priceCents: number): number {
  if (!Number.isInteger(priceCents) || priceCents <= 0) throw new Error("Invalid sale price")
  const tier = SUCCESS_FEE_TIERS.find((t) => t.belowCents === null || priceCents < t.belowCents)
  return tier!.feeCents
}

/** The GST included in a GST-inclusive amount (one eleventh), rounded to the cent. */
export function gstIncluded(inclusiveCents: number): number {
  return Math.round(inclusiveCents / 11)
}

export function formatAud(cents: number): string {
  const dollars = cents / 100
  return `A$${dollars.toLocaleString("en-AU", { minimumFractionDigits: Number.isInteger(dollars) ? 0 : 2, maximumFractionDigits: 2 })}`
}

/** Payment is due this many business days after the lot closes. */
export const PAYMENT_DUE_BUSINESS_DAYS = 2

/**
 * The due time for a buyer's payment: end of the Nth business day (Mon-Fri) after the
 * close, in Sydney time. Public holidays are not skipped.
 */
export function paymentDueAt(closedAt: Date, businessDays = PAYMENT_DUE_BUSINESS_DAYS): Date {
  const tz = "Australia/Sydney"
  const parts = (d: Date) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-AU", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" })
        .formatToParts(d)
        .map((x) => [x.type, x.value]),
    )
    return { y: Number(p.year), m: Number(p.month), d: Number(p.day), weekday: p.weekday as string }
  }
  // Walk calendar days in Sydney, counting weekdays.
  let { y, m, d } = parts(closedAt)
  let counted = 0
  while (counted < businessDays) {
    const next = new Date(Date.UTC(y, m - 1, d + 1, 12))
    ;({ y, m, d } = { y: next.getUTCFullYear(), m: next.getUTCMonth() + 1, d: next.getUTCDate() })
    const weekday = parts(new Date(Date.UTC(y, m - 1, d, 2))).weekday
    if (weekday !== "Sat" && weekday !== "Sun") counted++
  }
  // 23:59:59 Sydney time on that day: find the UTC instant whose Sydney date/time matches.
  const guess = Date.UTC(y, m - 1, d, 23, 59, 59)
  for (const offsetH of [10, 11]) {
    const candidate = new Date(guess - offsetH * 3_600_000)
    const p = parts(candidate)
    const hour = Number(new Intl.DateTimeFormat("en-AU", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(candidate))
    if (p.y === y && p.m === m && p.d === d && hour === 23) return candidate
  }
  return new Date(guess - 10 * 3_600_000)
}
