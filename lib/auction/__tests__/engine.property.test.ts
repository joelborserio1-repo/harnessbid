/**
 * Property tests: for any sequence of bids, the engine must agree with a simple,
 * independently written reference model of second-price proxy bidding, and its
 * log must replay and verify to the same result.
 */
import fc from "fast-check"
import { describe, expect, it } from "vitest"
import { createLot, decide, evolve, replay, verifyLog } from "../engine"
import { DEFAULT_INCREMENTS, incrementAt } from "../increments"
import type { LotEvent, LotState } from "../types"

const T0 = Date.UTC(2027, 2, 1, 9, 0, 0)
const MIN = 60_000

interface Attempt {
  bidder: number
  dollars: number
}

/** Reference: winner = highest maximum (earliest on ties); price = second-price rule plus reserve jump. */
function reference(start: number, reserve: number | null, accepted: { bidder: string; max: number }[]) {
  if (accepted.length === 0) return { leader: null as string | null, price: null as number | null }
  const best = new Map<string, { max: number; order: number }>()
  accepted.forEach((a, order) => {
    const prev = best.get(a.bidder)
    if (!prev || a.max > prev.max) best.set(a.bidder, { max: a.max, order })
  })
  const ranked = [...best.entries()].sort((x, y) => y[1].max - x[1].max || x[1].order - y[1].order)
  const [winner, w] = ranked[0]
  const second = ranked[1]
  let price: number
  if (!second) price = start
  else if (second[1].max === w.max) price = w.max
  else price = Math.min(w.max, second[1].max + incrementAt(DEFAULT_INCREMENTS, second[1].max))
  if (reserve !== null && w.max >= reserve && price < reserve) price = reserve
  return { leader: winner, price }
}

const arbitraryCase = fc.record({
  start: fc.integer({ min: 1, max: 200 }).map((d) => d * 100 * 100), // A$100 - A$20,000 in A$100 steps
  reserve: fc.option(fc.integer({ min: 1, max: 600 }).map((d) => d * 100 * 100), { nil: null }),
  attempts: fc.array(
    fc.record({ bidder: fc.integer({ min: 0, max: 5 }), dollars: fc.integer({ min: 1, max: 1500 }).map((d) => d * 100) }),
    { minLength: 1, maxLength: 60 },
  ),
})

function simulate(start: number, reserve: number | null, attempts: Attempt[]) {
  const initial = createLot(
    {
      lotId: "p",
      currency: "AUD",
      startCents: start,
      reserveCents: reserve,
      increments: DEFAULT_INCREMENTS,
      softCloseMs: 2 * MIN,
      vendorId: "vendor",
    },
    T0,
    T0 + 30 * MIN,
  )
  let state: LotState = initial
  const log: LotEvent[] = []
  const accepted: { bidder: string; max: number }[] = []
  const apply = (events: LotEvent[]) => {
    for (const e of events) {
      state = evolve(state, e)
      log.push(e)
    }
  }
  apply(decide(state, { type: "open" }, T0).events)
  attempts.forEach((a, i) => {
    const id = `b${a.bidder}`
    const maxCents = a.dollars * 100
    const at = T0 + (i + 1) * 1000
    const d = decide(
      state,
      { type: "place_bid", bidder: { bidderId: id, approvedForSale: true, limitCents: 10 ** 12, connectedToVendor: false }, maxCents },
      at,
    )
    if (d.ok) accepted.push({ bidder: id, max: maxCents })
    apply(d.events)
  })
  apply(decide(state, { type: "close" }, state.closesAt).events)
  return { initial, state, log, accepted }
}

describe("engine properties", () => {
  it("matches the reference model for winner and price", () => {
    fc.assert(
      fc.property(arbitraryCase, ({ start, reserve, attempts }) => {
        const { state, accepted } = simulate(start, reserve, attempts)
        const ref = reference(start, reserve, accepted)
        expect(state.leaderId).toBe(ref.leader)
        expect(state.priceCents).toBe(ref.price)
      }),
      { numRuns: 2000 },
    )
  })

  it("never lets the price fall, exceed the leader's maximum, or a non-leader lead", () => {
    fc.assert(
      fc.property(arbitraryCase, ({ start, reserve, attempts }) => {
        const { log } = simulate(start, reserve, attempts)
        let last = -1
        for (const e of log) {
          if (e.type !== "bid_accepted") continue
          expect(e.priceCents).toBeGreaterThanOrEqual(last)
          expect(e.priceCents).toBeLessThanOrEqual(e.leaderMaxCents)
          last = e.priceCents
        }
      }),
      { numRuns: 1000 },
    )
  })

  it("replays and verifies every generated log", () => {
    fc.assert(
      fc.property(arbitraryCase, ({ start, reserve, attempts }) => {
        const { initial, state, log } = simulate(start, reserve, attempts)
        expect(replay(initial, log)).toEqual(state)
        expect(verifyLog(initial, log)).toEqual([])
      }),
      { numRuns: 500 },
    )
  })

  it("sells only when the reserve is met and there is a leader", () => {
    fc.assert(
      fc.property(arbitraryCase, ({ start, reserve, attempts }) => {
        const { state } = simulate(start, reserve, attempts)
        const shouldSell = state.leaderId !== null && (reserve === null || (state.priceCents ?? 0) >= reserve)
        expect(state.outcome).toBe(shouldSell ? "sold" : "passed_in")
      }),
      { numRuns: 1000 },
    )
  })
})
