/** Sale times are entered and shown in the sale's time zone (default Australia/Sydney). */
export const SALE_TZ = "Australia/Sydney"

function offsetMs(utcMs: number, tz: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(utcMs))
      .filter((p) => p.type !== "literal")
      .map((p) => [p.type, Number(p.value)]),
  )
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
  return asUtc - Math.floor(utcMs / 1000) * 1000
}

/** "2027-03-01T19:00" in `tz` -> Date. */
export function zonedInputToDate(value: string, tz = SALE_TZ): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!m) return new Date(NaN)
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])
  let utc = guess - offsetMs(guess, tz)
  utc = guess - offsetMs(utc, tz)
  return new Date(utc)
}

/** Date -> "2027-03-01T19:00" in `tz`, for datetime-local inputs. */
export function dateToZonedInput(date: Date | string | null | undefined, tz = SALE_TZ): string {
  if (!date) return ""
  const d = new Date(date)
  const local = new Date(d.getTime() + offsetMs(d.getTime(), tz))
  return local.toISOString().slice(0, 16)
}

export function formatSaleTime(date: Date | string | number | null | undefined, tz = SALE_TZ): string {
  if (date === null || date === undefined) return "TBC"
  return new Intl.DateTimeFormat("en-AU", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(date))
}

export const aud = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? "–" : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 }).format(cents / 100)
