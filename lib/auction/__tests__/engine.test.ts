import { describe, expect, it } from "vitest"
import { createLot, decide, evolve, minimumNextBid, publicView, replay, verifyLog } from "../engine"
import { DEFAULT_INCREMENTS, incrementAt } from "../increments"
import type { BidderContext, Command, LotEvent, LotState } from "../types"

const $ = (dollars: number) => dollars * 100
const T0 = Date.UTC(2027, 2, 1, 9, 0, 0)
const MIN = 60_000

function lot(overrides: Partial<{ start: number; reserve: number | null; softCloseMs: number }> = {}) {
  return createLot(
    {
      lotId: "lot-1",
      currency: "AUD",
      startCents: $(overrides.start ?? 1000),
      reserveCents: overrides.reserve === undefined ? null : overrides.reserve === null ? null : $(overrides.reserve),
      increments: DEFAULT_INCREMENTS,
      softCloseMs: overrides.softCloseMs ?? 2 * MIN,
      vendorId: "vendor",
    },
    T0,
    T0 + 60 * MIN,
  )
}

const bidder = (id: string, limit = 1_000_000): BidderContext => ({
  bidderId: id,
  approvedForSale: true,
  limitCents: $(limit),
  connectedToVendor: false,
})

/** Applies a command and returns the new state plus the decision. */
function run(state: LotState, command: Command, at: number) {
  const decision = decide(state, command, at)
  const next = decision.events.reduce(evolve, state)
  return { state: next, decision, events: decision.events }
}

function openLot(state = lot()) {
  return run(state, { type: "open" }, T0).state
}

function bid(state: LotState, id: string, dollars: number, at = T0 + MIN) {
  return run(state, { type: "place_bid", bidder: bidder(id), maxCents: $(dollars) }, at)
}

describe("increments", () => {
  it("uses the band for the current price", () => {
    expect(incrementAt(DEFAULT_INCREMENTS, $(0))).toBe($(250))
    expect(incrementAt(DEFAULT_INCREMENTS, $(4_999))).toBe($(250))
    expect(incrementAt(DEFAULT_INCREMENTS, $(5_000))).toBe($(500))
    expect(incrementAt(DEFAULT_INCREMENTS, $(99_999))).toBe($(2_500))
    expect(incrementAt(DEFAULT_INCREMENTS, $(250_000))).toBe($(5_000))
  })
})

describe("lot lifecycle", () => {
  it("cannot open early or bid before opening", () => {
    const s = lot()
    expect(decide(s, { type: "open" }, T0 - 1).ok).toBe(false)
    expect(bid(s, "a", 1000).decision).toMatchObject({ ok: false, reason: "lot_not_open" })
  })

  it("first bid leads at the opening price, not its maximum", () => {
    const { state } = bid(openLot(), "a", 8000)
    expect(state.priceCents).toBe($(1000))
    expect(state.leaderId).toBe("a")
    expect(minimumNextBid(state)).toBe($(1250))
  })
})

describe("proxy bidding", () => {
  it("a higher maximum takes the lead one increment above the old maximum", () => {
    let s = bid(openLot(), "a", 3000).state
    s = bid(s, "b", 10_000).state
    expect(s.leaderId).toBe("b")
    expect(s.priceCents).toBe($(3250))
  })

  it("a lower maximum pushes the leader's price up but does not take the lead", () => {
    let s = bid(openLot(), "a", 10_000).state
    s = bid(s, "b", 3000).state
    expect(s.leaderId).toBe("a")
    expect(s.priceCents).toBe($(3250))
  })

  it("price is capped at the winning maximum", () => {
    let s = bid(openLot(), "a", 3000).state
    s = bid(s, "b", 3100).state
    expect(s.leaderId).toBe("b")
    expect(s.priceCents).toBe($(3100))
  })

  it("equal maximums: the earlier bidder keeps the lead at that amount", () => {
    let s = bid(openLot(), "a", 5000).state
    s = bid(s, "b", 5000).state
    expect(s.leaderId).toBe("a")
    expect(s.priceCents).toBe($(5000))
  })

  it("leader raising their maximum does not raise the price", () => {
    let s = bid(openLot(), "a", 3000).state
    s = bid(s, "b", 2000).state
    const before = s.priceCents
    s = bid(s, "a", 9000).state
    expect(s.priceCents).toBe(before)
    expect(s.leaderMaxCents).toBe($(9000))
  })

  it("leader capped at their own maximum pays runner-up + increment after raising (found by property test)", () => {
    let s = bid(openLot(lot({ start: 100 })), "a", 200).state
    s = bid(s, "b", 400).state
    expect(s.priceCents).toBe($(400)) // capped: a's 200 + 250 would be 450
    s = bid(s, "b", 500).state
    expect(s.priceCents).toBe($(450))
  })

  it("leader must raise, not repeat, their maximum", () => {
    const s = bid(openLot(), "a", 3000).state
    expect(bid(s, "a", 3000).decision).toMatchObject({ ok: false, reason: "must_raise_maximum" })
  })
})

describe("reserve", () => {
  it("jumps the price to the reserve when the leading maximum meets it", () => {
    const s = bid(openLot(lot({ reserve: 20_000 })), "a", 25_000).state
    expect(s.priceCents).toBe($(20_000))
    expect(publicView(s).reserveMet).toBe(true)
  })

  it("does not reveal the maximum when the reserve is not met", () => {
    const s = bid(openLot(lot({ reserve: 20_000 })), "a", 15_000).state
    expect(s.priceCents).toBe($(1000))
    expect(publicView(s, "a")).not.toHaveProperty("leaderMaxCents")
    expect(publicView(s).reserveMet).toBe(false)
  })

  it("passes in below reserve and sells at or above it", () => {
    const end = T0 + 61 * MIN
    const under = bid(openLot(lot({ reserve: 20_000 })), "a", 15_000).state
    expect(run(under, { type: "close" }, end).state.outcome).toBe("passed_in")
    const over = bid(openLot(lot({ reserve: 20_000 })), "a", 21_000).state
    const closed = run(over, { type: "close" }, end).state
    expect(closed.outcome).toBe("sold")
    expect(closed.priceCents).toBe($(20_000))
  })
})

describe("validation", () => {
  const s = openLot()
  const attempt = (b: BidderContext, dollars: number) =>
    decide(s, { type: "place_bid", bidder: b, maxCents: $(dollars) }, T0 + MIN)

  it("rejects unapproved, over-limit and vendor-connected bidders", () => {
    expect(attempt({ ...bidder("x"), approvedForSale: false }, 2000)).toMatchObject({ reason: "not_approved" })
    expect(attempt(bidder("x", 1500), 2000)).toMatchObject({ reason: "over_limit" })
    expect(attempt({ ...bidder("x"), connectedToVendor: true }, 2000)).toMatchObject({ reason: "vendor_connected" })
    expect(attempt(bidder("vendor"), 2000)).toMatchObject({ reason: "vendor_connected" })
  })

  it("rejects bids below the minimum and amounts with cents", () => {
    expect(attempt(bidder("x"), 900)).toMatchObject({ reason: "below_minimum" })
    expect(decide(s, { type: "place_bid", bidder: bidder("x"), maxCents: 200_050 }, T0 + MIN)).toMatchObject({
      reason: "invalid_amount",
    })
  })

  it("records rejected bids in the log without changing the lot", () => {
    const r = bid(s, "x", 900)
    expect(r.events).toHaveLength(1)
    expect(r.events[0].type).toBe("bid_rejected")
    expect(r.state.priceCents).toBe(s.priceCents)
  })
})

describe("closing and soft close", () => {
  it("extends the close when a bid lands inside the window", () => {
    const s = openLot()
    const at = s.closesAt - 30_000
    const r = bid(s, "a", 2000, at)
    expect(r.events.map((e) => e.type)).toEqual(["bid_accepted", "lot_extended"])
    expect(r.state.closesAt).toBe(at + 2 * MIN)
  })

  it("does not extend for bids outside the window", () => {
    const s = openLot()
    expect(bid(s, "a", 2000, s.closesAt - 3 * MIN).state.closesAt).toBe(s.closesAt)
  })

  it("rejects a bid at or after the close time, whatever the client showed", () => {
    const s = openLot()
    expect(bid(s, "a", 2000, s.closesAt).decision).toMatchObject({ ok: false, reason: "lot_closed" })
  })

  it("cannot close before the (extended) close time", () => {
    const s = bid(openLot(), "a", 2000, T0 + 59 * MIN).state
    expect(decide(s, { type: "close" }, T0 + 60 * MIN).ok).toBe(false)
    expect(decide(s, { type: "close" }, T0 + 61 * MIN).ok).toBe(true)
  })

  it("pause then resume extends the close by the pause length", () => {
    let s = openLot()
    s = run(s, { type: "pause", actorId: "admin", reason: "db failover" }, T0 + 10 * MIN).state
    expect(bid(s, "a", 2000, T0 + 11 * MIN).decision).toMatchObject({ reason: "lot_not_open" })
    s = run(s, { type: "resume", actorId: "admin", reason: "recovered" }, T0 + 15 * MIN).state
    expect(s.closesAt).toBe(T0 + 65 * MIN)
  })

  it("a backdated (outage) pause extends the close by the whole outage", () => {
    let s = openLot()
    // Database down from T0+50 to T0+62; the lot was due to close at T0+60.
    const paused = run(s, { type: "pause", actorId: "watchdog", reason: "outage", effectiveFrom: T0 + 50 * MIN }, T0 + 62 * MIN)
    expect(paused.decision.events[0]).toMatchObject({ type: "lot_paused", at: T0 + 62 * MIN, pausedFrom: T0 + 50 * MIN })
    s = run(paused.state, { type: "resume", actorId: "watchdog", reason: "ok" }, T0 + 63 * MIN).state
    // 10 minutes were left at T0+50, so the lot closes 10 minutes after resuming.
    expect(s.closesAt).toBe(T0 + 73 * MIN)
  })

  it("rejects a backdated pause in the future, before opening, or at/after the close", () => {
    const s = openLot()
    const pause = (from: number, now: number) => decide(s, { type: "pause", actorId: "w", reason: "x", effectiveFrom: from }, now)
    expect(pause(T0 + 5 * MIN, T0 + 4 * MIN)).toMatchObject({ ok: false, reason: "invalid_pause" })
    expect(pause(T0 - MIN, T0 + 4 * MIN)).toMatchObject({ ok: false, reason: "invalid_pause" })
    expect(pause(T0 + 60 * MIN, T0 + 61 * MIN)).toMatchObject({ ok: false, reason: "invalid_pause" })
  })

  it("an ordinary pause records no pausedFrom, so older logs hash the same", () => {
    const e = decide(openLot(), { type: "pause", actorId: "a", reason: "r" }, T0 + MIN).events[0]
    expect("pausedFrom" in e).toBe(false)
  })

  it("verifyLog accepts a log with a backdated pause", () => {
    const initial = lot()
    let s = initial
    const events: LotEvent[] = []
    const step = (c: Command, at: number) => {
      const r = run(s, c, at)
      events.push(...r.decision.events)
      s = r.state
    }
    step({ type: "open" }, T0)
    step({ type: "pause", actorId: "w", reason: "outage", effectiveFrom: T0 + 5 * MIN }, T0 + 7 * MIN)
    step({ type: "resume", actorId: "w", reason: "ok" }, T0 + 8 * MIN)
    expect(verifyLog(initial, events)).toEqual([])
    expect(replay(initial, events)).toEqual(s)
  })
})

describe("withdrawal (SAL-4)", () => {
  it("withdraws before opening with a reason, and the lot can then never open or take bids", () => {
    const s = lot()
    expect(decide(s, { type: "withdraw", actorId: "admin", reason: " " }, T0 - MIN).ok).toBe(false)
    const w = run(s, { type: "withdraw", actorId: "admin", reason: "Vet issue" }, T0 - MIN).state
    expect(w.status).toBe("withdrawn")
    expect(decide(w, { type: "open" }, T0).ok).toBe(false)
    expect(bid(w, "a", 2000).decision).toMatchObject({ ok: false, reason: "lot_not_open" })
  })

  it("cannot withdraw once open", () => {
    expect(decide(openLot(), { type: "withdraw", actorId: "admin", reason: "Vet issue" }, T0 + MIN).ok).toBe(false)
  })
})

describe("replay and audit", () => {
  function scenario() {
    const log: LotEvent[] = []
    let s = lot({ reserve: 12_000 })
    const step = (c: Command, at: number) => {
      const r = run(s, c, at)
      log.push(...r.events)
      s = r.state
    }
    step({ type: "open" }, T0)
    step({ type: "place_bid", bidder: bidder("a"), maxCents: $(5000) }, T0 + MIN)
    step({ type: "place_bid", bidder: bidder("b"), maxCents: $(4000) }, T0 + 2 * MIN)
    step({ type: "place_bid", bidder: bidder("c"), maxCents: $(900) }, T0 + 3 * MIN) // rejected
    step({ type: "place_bid", bidder: bidder("b"), maxCents: $(15_000) }, T0 + 59 * MIN)
    step({ type: "close" }, T0 + 62 * MIN)
    return { initial: lot({ reserve: 12_000 }), log, final: s }
  }

  it("replaying the log rebuilds the exact final state", () => {
    const { initial, log, final } = scenario()
    expect(replay(initial, log)).toEqual(final)
    expect(final.outcome).toBe("sold")
    expect(final.leaderId).toBe("b")
    expect(final.priceCents).toBe($(12_000))
  })

  it("verifyLog accepts an honest log and catches a tampered price", () => {
    const { initial, log } = scenario()
    expect(verifyLog(initial, log)).toEqual([])
    const tampered = log.map((e) => (e.type === "bid_accepted" && e.bidderId === "b" ? { ...e, priceCents: e.priceCents + 100 } : e))
    expect(verifyLog(initial, tampered).length).toBeGreaterThan(0)
  })

  it("rejects out-of-order events", () => {
    const { initial, log } = scenario()
    expect(() => replay(initial, [log[1], log[0]])).toThrow(/out of order/)
  })
})
