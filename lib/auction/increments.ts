import type { Cents, IncrementTable } from "./types"

/** Default HarnessBid increment table (AUD), matching the v1 product requirements. */
export const DEFAULT_INCREMENTS: IncrementTable = [
  { upToCents: 5_000_00, incrementCents: 250_00 },
  { upToCents: 20_000_00, incrementCents: 500_00 },
  { upToCents: 50_000_00, incrementCents: 1_000_00 },
  { upToCents: 100_000_00, incrementCents: 2_500_00 },
  { upToCents: null, incrementCents: 5_000_00 },
]

export function validateIncrementTable(table: IncrementTable): void {
  if (table.length === 0) throw new Error("Increment table is empty")
  let previous = -1
  table.forEach((band, i) => {
    if (!Number.isInteger(band.incrementCents) || band.incrementCents <= 0) {
      throw new Error(`Band ${i}: increment must be a positive integer number of cents`)
    }
    const isLast = i === table.length - 1
    if (isLast !== (band.upToCents === null)) {
      throw new Error("Only the last band may (and must) be open-ended")
    }
    if (band.upToCents !== null) {
      if (band.upToCents <= previous) throw new Error(`Band ${i}: bands must ascend`)
      previous = band.upToCents
    }
  })
}

/** Increment that applies when the price stands at `priceCents`. */
export function incrementAt(table: IncrementTable, priceCents: Cents): Cents {
  for (const band of table) {
    if (band.upToCents === null || priceCents < band.upToCents) return band.incrementCents
  }
  // Unreachable for a validated table.
  throw new Error("Increment table has no open-ended band")
}
