import { describe, expect, it } from "vitest"
import { formatAud, gstIncluded, paymentDueAt, successFeeCents } from "../fees"

describe("success fee tiers", () => {
  it("uses the tier below each boundary", () => {
    expect(successFeeCents(300_00)).toBe(149_00)
    expect(successFeeCents(4_999_00)).toBe(149_00)
    expect(successFeeCents(5_000_00)).toBe(395_00)
    expect(successFeeCents(19_999_00)).toBe(395_00)
    expect(successFeeCents(20_000_00)).toBe(895_00)
    expect(successFeeCents(50_000_00)).toBe(1_495_00)
    expect(successFeeCents(250_000_00)).toBe(1_495_00)
  })
  it("rejects nonsense prices", () => {
    expect(() => successFeeCents(0)).toThrow()
    expect(() => successFeeCents(10.5)).toThrow()
  })
  it("works out GST and formats money", () => {
    expect(gstIncluded(395_00)).toBe(35_91)
    expect(formatAud(395_00)).toBe("A$395")
    expect(formatAud(35_91)).toBe("A$35.91")
  })
})

describe("payment due date", () => {
  const sydney = (d: Date) =>
    new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d)

  it("is the end of the second business day in Sydney", () => {
    // Monday 14 Dec 2026, 8 pm Sydney (AEDT, UTC+11) -> Wednesday 16 Dec, 23:59
    expect(sydney(paymentDueAt(new Date("2026-12-14T09:00:00Z")))).toBe("Wed, 16 Dec, 23:59")
  })
  it("skips the weekend", () => {
    // Friday 18 Dec 2026, 2 pm Sydney -> Tuesday 22 Dec
    expect(sydney(paymentDueAt(new Date("2026-12-18T03:00:00Z")))).toBe("Tue, 22 Dec, 23:59")
    // Saturday close -> Tuesday
    expect(sydney(paymentDueAt(new Date("2026-12-19T03:00:00Z")))).toBe("Tue, 22 Dec, 23:59")
  })
  it("handles standard time (AEST, UTC+10)", () => {
    // Thursday 4 June 2026 -> Monday 8 June
    expect(sydney(paymentDueAt(new Date("2026-06-04T02:00:00Z")))).toBe("Mon, 8 June, 23:59")
  })
})
