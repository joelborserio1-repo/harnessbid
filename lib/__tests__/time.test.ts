import { describe, expect, it } from "vitest"
import { dateToZonedInput, zonedInputToDate } from "../time"

describe("sale time zone conversion", () => {
  it("handles Sydney daylight saving (AEDT, UTC+11) and standard time (AEST, UTC+10)", () => {
    expect(zonedInputToDate("2027-01-15T19:00").toISOString()).toBe("2027-01-15T08:00:00.000Z")
    expect(zonedInputToDate("2027-07-15T19:00").toISOString()).toBe("2027-07-15T09:00:00.000Z")
  })
  it("round-trips", () => {
    for (const v of ["2027-01-15T19:00", "2027-04-04T01:30", "2027-10-03T03:30", "2027-07-01T00:00"]) {
      expect(dateToZonedInput(zonedInputToDate(v))).toBe(v)
    }
  })
  it("rejects malformed input", () => {
    expect(Number.isNaN(zonedInputToDate("tomorrow").getTime())).toBe(true)
  })
})
