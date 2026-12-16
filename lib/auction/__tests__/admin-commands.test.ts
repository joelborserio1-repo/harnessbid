/**
 * Staff commands in the engine: extending a close, retracting a bid (two-person) and
 * voiding a lot (two-person). Every log they produce must verify and replay.
 */
import fc from "fast-check"
import { describe, expect, it } from "vitest"
import { createLot, decide, evolve, recomputePosition, replay, standingBids, verifyLog } from "../engine"
import { DEFAULT_INCREMENTS } from "../increments"
import type { BidderContext, Command, LotEvent, LotState } from "../types"
import { MAX_EXTEND_MS } from "../types"

const $ = (d: number) => d * 100
const T0 = Date.UTC(2027, 2, 1, 9, 0, 0)
const MIN = 60_000

function initialLot(reserve: number | null = null) {
  return createLot(
    {
      lotId: "lot-a",
      currency: "AUD",
      startCents: $(1000),
      reserveCents: reserve === null ? null : $(reserve),
      increments: DEFAULT_INCREMENTS,
      softCloseMs: 2 * MIN,
      vendorId: "vendor",
    },
    T0,
    T0 + 60 * MIN,
  )
}

const bidder = (id: string): BidderContext => ({ bidderId: id, approvedForSale: true, limitCents: $(10_000_000), connectedToVendor: false })

/** A lot and its whole log, so every test can check verifyLog and replay. */
class Lot {
  readonly initial: LotState
  state: LotState
  log: LotEvent[] = []
  constructor(reserve: number | null = null) {
    this.initial = initialLot(reserve)
    this.state = this.initial
  }
  run(command: Command, at: number) {
    const d = decide(this.state, command, at)
    for (const e of d.events) {
      this.state = evolve(this.state, e)
      this.log.push(e)
    }
    return d
  }
  open() {
    return this.run({ type: "open" }, T0)
  }
  bid(id: string, dollars: number, at = T0 + MIN) {
    return this.run({ type: "place_bid", bidder: bidder(id), maxCents: $(dollars) }, at)
  }
  voidBid(seq: number, at = T0 + 10 * MIN, who = { actorId: "admin-1", approverId: "admin-2" }) {
    return this.run({ type: "void_bid", ...who, reason: "Bidder keyed the wrong amount", voidSeq: seq, bids: standingBids(this.log) }, at)
  }
  assertAuditable() {
    expect(verifyLog(this.initial, this.log)).toEqual([])
    expect(replay(this.initial, this.log)).toEqual(this.state)
  }
}

describe("extend", () => {
  it("moves an open lot's close and is recorded with who and why", () => {
    const lot = new Lot()
    lot.open()
    const d = lot.run({ type: "extend", actorId: "admin-1", reason: " Vet query on lot " , byMs: 5 * MIN }, T0 + 5 * MIN)
    expect(d.ok).toBe(true)
    expect(lot.state.closesAt).toBe(T0 + 65 * MIN)
    expect(d.events[0]).toMatchObject({ type: "lot_extended", actorId: "admin-1", reason: "Vet query on lot", closesAt: T0 + 65 * MIN })
    lot.assertAuditable()
  })

  it("adds to the pause when extended while paused", () => {
    const lot = new Lot()
    lot.open()
    lot.run({ type: "pause", actorId: "admin-1", reason: "Feed down" }, T0 + 10 * MIN)
    lot.run({ type: "extend", actorId: "admin-1", reason: "Extra time", byMs: 3 * MIN }, T0 + 12 * MIN)
    lot.run({ type: "resume", actorId: "admin-1", reason: "Back" }, T0 + 20 * MIN)
    expect(lot.state.closesAt).toBe(T0 + 60 * MIN + 3 * MIN + 10 * MIN)
    lot.assertAuditable()
  })

  it("refuses bad extensions", () => {
    const lot = new Lot()
    const r = (byMs: number, reason = "Reason here", at = T0 + MIN) => decide(lot.state, { type: "extend", actorId: "a", reason, byMs }, at)
    expect(r(MIN)).toMatchObject({ ok: false, reason: "lot_not_open" }) // scheduled
    lot.open()
    expect(r(0)).toMatchObject({ ok: false, reason: "invalid_extension" })
    expect(r(1.5)).toMatchObject({ ok: false, reason: "invalid_extension" })
    expect(r(MAX_EXTEND_MS + 1)).toMatchObject({ ok: false, reason: "invalid_extension" })
    expect(r(MIN, "  ")).toMatchObject({ ok: false, reason: "invalid_extension" })
    expect(r(MIN, "ok", T0 + 60 * MIN)).toMatchObject({ ok: false, reason: "lot_closed" }) // due to close
  })

  it("an unattributed lot_extended outside a bid still fails the audit", () => {
    const lot = new Lot()
    lot.open()
    const forged: LotEvent = { type: "lot_extended", seq: 2, at: T0 + MIN, closesAt: T0 + 90 * MIN }
    expect(verifyLog(lot.initial, [...lot.log, forged])).toEqual(["seq 2: unexpected lot_extended event"])
  })

  it("a tampered staff extension fails the audit", () => {
    const lot = new Lot()
    lot.open()
    lot.run({ type: "extend", actorId: "admin-1", reason: "Extra", byMs: 2 * MIN }, T0 + MIN)
    const tampered = lot.log.map((e) => (e.type === "lot_extended" ? { ...e, closesAt: e.closesAt + 10 * MAX_EXTEND_MS } : e))
    expect(verifyLog(lot.initial, tampered)).toHaveLength(1)
  })
})

describe("void_bid (retraction)", () => {
  it("recomputes the lot without the retracted bid and lowers the price", () => {
    const lot = new Lot()
    lot.open()
    lot.bid("amy", 2000) // seq 2
    const fat = lot.bid("ben", 50_000) // seq 3: meant 5,000
    lot.bid("cat", 3000) // seq 4
    expect(lot.state.leaderId).toBe("ben")
    const fatSeq = fat.events[0].seq

    const d = lot.voidBid(fatSeq)
    expect(d.ok).toBe(true)
    expect(d.events[0]).toMatchObject({ type: "bid_voided", voidedSeq: fatSeq, bidderId: "ben", actorId: "admin-1", approverId: "admin-2" })
    // Without ben: cat (3,000) leads amy (2,000) at one increment over 2,000.
    expect(lot.state.leaderId).toBe("cat")
    expect(lot.state.leaderMaxCents).toBe($(3000))
    expect(lot.state.runnerUpMaxCents).toBe($(2000))
    expect(lot.state.priceCents).toBeLessThan($(3000))
    expect(lot.state.bidCount).toBe(2)
    lot.assertAuditable()

    // Bidding carries on from the corrected position, and the log still audits.
    lot.bid("ben", 5000, T0 + 11 * MIN)
    expect(lot.state.leaderId).toBe("ben")
    lot.assertAuditable()
  })

  it("needs two different people and a reason", () => {
    const lot = new Lot()
    lot.open()
    const seq = lot.bid("amy", 2000).events[0].seq
    const same = decide(lot.state, { type: "void_bid", actorId: "x", approverId: "x", reason: "Reason", voidSeq: seq, bids: standingBids(lot.log) }, T0 + 2 * MIN)
    expect(same).toMatchObject({ ok: false, reason: "invalid_void", events: [] })
    const noReason = decide(lot.state, { type: "void_bid", actorId: "x", approverId: "y", reason: " ", voidSeq: seq, bids: standingBids(lot.log) }, T0 + 2 * MIN)
    expect(noReason).toMatchObject({ ok: false, reason: "invalid_void" })
  })

  it("can't retract the same bid twice, a non-bid, or after the close", () => {
    const lot = new Lot()
    lot.open()
    const seq = lot.bid("amy", 2000).events[0].seq
    lot.bid("ben", 2500)
    expect(lot.voidBid(seq).ok).toBe(true)
    expect(lot.voidBid(seq)).toMatchObject({ ok: false, reason: "invalid_void" })
    expect(lot.voidBid(1)).toMatchObject({ ok: false, reason: "invalid_void" }) // lot_opened
    lot.run({ type: "close" }, T0 + 60 * MIN)
    const last = standingBids(lot.log)[0].seq
    expect(lot.voidBid(last, T0 + 61 * MIN)).toMatchObject({ ok: false, reason: "lot_closed" })
    lot.assertAuditable()
  })

  it("retracting the only bid leaves the lot with no bids", () => {
    const lot = new Lot()
    lot.open()
    const seq = lot.bid("amy", 2000).events[0].seq
    lot.voidBid(seq)
    expect(lot.state).toMatchObject({ priceCents: null, leaderId: null, leaderMaxCents: null, bidCount: 0 })
    lot.run({ type: "close" }, T0 + 60 * MIN)
    expect(lot.state.outcome).toBe("passed_in")
    lot.assertAuditable()
  })

  it("a forged retraction (wrong recomputed price) fails the audit", () => {
    const lot = new Lot()
    lot.open()
    lot.bid("amy", 2000)
    const seq = lot.bid("ben", 9000).events[0].seq
    lot.voidBid(seq)
    const forged = lot.log.map((e) => (e.type === "bid_voided" ? { ...e, priceCents: $(9000) } : e))
    expect(verifyLog(lot.initial, forged)).toHaveLength(1)
  })
})

describe("void_lot", () => {
  it("voids an open lot", () => {
    const lot = new Lot()
    lot.open()
    lot.bid("amy", 2000)
    const d = lot.run({ type: "void_lot", actorId: "admin-1", approverId: "admin-2", reason: "Horse injured in the stable" }, T0 + 5 * MIN)
    expect(d.ok).toBe(true)
    expect(lot.state.status).toBe("withdrawn")
    expect(decide(lot.state, { type: "place_bid", bidder: bidder("ben"), maxCents: $(5000) }, T0 + 6 * MIN)).toMatchObject({ ok: false, reason: "lot_not_open" })
    lot.assertAuditable()
  })

  it("voids a closed, sold result", () => {
    const lot = new Lot()
    lot.open()
    lot.bid("amy", 2000)
    lot.run({ type: "close" }, T0 + 60 * MIN)
    expect(lot.state.outcome).toBe("sold")
    lot.run({ type: "void_lot", actorId: "admin-1", approverId: "admin-2", reason: "Vendor didn't own the horse" }, T0 + 70 * MIN)
    expect(lot.state).toMatchObject({ status: "withdrawn", outcome: null })
    lot.assertAuditable()
  })

  it("refuses self-approval, scheduled lots and repeat voids", () => {
    const lot = new Lot()
    const cmd = (actorId: string, approverId: string): Command => ({ type: "void_lot", actorId, approverId, reason: "Reason" })
    expect(decide(lot.state, cmd("a", "b"), T0)).toMatchObject({ ok: false, reason: "lot_not_open" })
    lot.open()
    expect(decide(lot.state, cmd("a", "a"), T0)).toMatchObject({ ok: false, reason: "invalid_void" })
    expect(decide(lot.state, cmd("a", ""), T0)).toMatchObject({ ok: false, reason: "invalid_void" })
    lot.run(cmd("a", "b"), T0 + MIN)
    expect(decide(lot.state, cmd("a", "b"), T0 + 2 * MIN)).toMatchObject({ ok: false, reason: "lot_not_open" })
  })
})

describe("properties", () => {
  const step = fc.oneof(
    fc.record({ kind: fc.constant("bid" as const), bidder: fc.integer({ min: 0, max: 4 }), dollars: fc.integer({ min: 10, max: 400 }).map((d) => d * 100) }),
    fc.record({ kind: fc.constant("void" as const), pick: fc.nat() }),
    fc.record({ kind: fc.constant("extend" as const), minutes: fc.integer({ min: 1, max: 30 }) }),
  )

  it("any mix of bids, retractions and extensions verifies, replays, and matches a fresh lot of the standing bids", () => {
    fc.assert(
      fc.property(fc.option(fc.integer({ min: 15, max: 300 }).map((d) => d * 100), { nil: null }), fc.array(step, { minLength: 1, maxLength: 50 }), (reserve, steps) => {
        const lot = new Lot(reserve)
        lot.open()
        let at = T0 + 1000
        for (const s of steps) {
          at += 1000
          if (s.kind === "bid") lot.bid(`b${s.bidder}`, s.dollars, at)
          else if (s.kind === "extend") lot.run({ type: "extend", actorId: "admin-1", reason: "More time", byMs: s.minutes * MIN }, at)
          else {
            const standing = standingBids(lot.log)
            if (standing.length) lot.voidBid(standing[s.pick % standing.length].seq, at)
          }
        }
        expect(verifyLog(lot.initial, lot.log)).toEqual([])
        expect(replay(lot.initial, lot.log)).toEqual(lot.state)

        // The position equals the proxy rules applied to the standing bids alone.
        const standing = standingBids(lot.log)
        const fresh = recomputePosition(lot.state.config, standing)
        expect({ ...fresh }).toEqual({
          priceCents: lot.state.priceCents,
          leaderId: lot.state.leaderId,
          leaderMaxCents: lot.state.leaderMaxCents,
          leaderSeq: lot.state.leaderSeq,
          runnerUpMaxCents: lot.state.runnerUpMaxCents,
        })
        expect(lot.state.bidCount).toBe(standing.length)
      }),
      { numRuns: 300 },
    )
  })
})
