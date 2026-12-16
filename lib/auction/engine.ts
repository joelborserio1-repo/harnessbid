/**
 * HarnessBid auction engine: a pure, deterministic core.
 *
 *   decide(state, command, now) -> events      (validates and decides; no side effects)
 *   evolve(state, event)        -> state       (applies one recorded event)
 *   replay(initial, events)     -> state       (rebuilds a lot from its log)
 *   verifyLog(initial, events)  -> problems    (re-decides every bid and checks the log agrees)
 *
 * The store calls `decide` while holding the lot's row lock, so commands for one
 * lot are strictly ordered. The rules implemented here are the "Auction rules"
 * section of the v1 product requirements.
 */
import { canonicalJson } from "./canonical"
import { incrementAt, validateIncrementTable } from "./increments"
import type {
  BidderContext,
  Cents,
  Command,
  Decision,
  EpochMs,
  LotConfig,
  LotEvent,
  LotState,
  RejectReason,
  StandingBid,
} from "./types"
import { MAX_EXTEND_MS, WATCHDOG_ACTOR_ID } from "./types"

export function createLot(config: LotConfig, opensAt: EpochMs, closesAt: EpochMs): LotState {
  validateIncrementTable(config.increments)
  if (!Number.isInteger(config.startCents) || config.startCents < 0) throw new Error("Invalid start price")
  if (config.reserveCents !== null && (!Number.isInteger(config.reserveCents) || config.reserveCents < 0)) {
    throw new Error("Invalid reserve")
  }
  if (!(closesAt > opensAt)) throw new Error("Lot must close after it opens")
  if (!(config.softCloseMs >= 0)) throw new Error("Invalid soft-close window")
  return {
    config,
    status: "scheduled",
    opensAt,
    closesAt,
    pausedAt: null,
    pausedBy: null,
    priceCents: null,
    leaderId: null,
    leaderMaxCents: null,
    leaderSeq: null,
    runnerUpMaxCents: null,
    bidCount: 0,
    lastSeq: 0,
    outcome: null,
  }
}

/** The lowest maximum a non-leading bidder may submit now. */
export function minimumNextBid(state: LotState): Cents {
  if (state.priceCents === null) return state.config.startCents
  return state.priceCents + incrementAt(state.config.increments, state.priceCents)
}

export function reserveMet(state: LotState): boolean {
  const reserve = state.config.reserveCents
  return reserve === null || (state.priceCents !== null && state.priceCents >= reserve)
}

export function decide(state: LotState, command: Command, now: EpochMs): Decision {
  let seq = state.lastSeq
  const next = () => ++seq

  switch (command.type) {
    case "open": {
      if (state.status !== "scheduled") return reject("lot_not_open")
      if (now < state.opensAt) return reject("too_early")
      return accept([{ type: "lot_opened", seq: next(), at: now }])
    }

    case "pause": {
      if (state.status !== "open") return reject("lot_not_open")
      const from = command.effectiveFrom
      if (from === undefined) {
        return accept([{ type: "lot_paused", seq: next(), at: now, actorId: command.actorId, reason: command.reason }])
      }
      if (!Number.isFinite(from) || from > now || from < state.opensAt || from >= state.closesAt) {
        return reject("invalid_pause")
      }
      return accept([
        { type: "lot_paused", seq: next(), at: now, actorId: command.actorId, reason: command.reason, pausedFrom: from },
      ])
    }

    case "resume": {
      if (state.status !== "paused" || state.pausedAt === null) return reject("lot_not_open")
      const closesAt = state.closesAt + (now - state.pausedAt)
      return accept([
        { type: "lot_resumed", seq: next(), at: now, actorId: command.actorId, reason: command.reason, closesAt },
      ])
    }

    case "close": {
      if (state.status !== "open") return reject("lot_not_open")
      if (now < state.closesAt) return reject("too_early")
      const sold = state.leaderId !== null && reserveMet(state)
      return accept([
        {
          type: "lot_closed",
          seq: next(),
          at: now,
          outcome: sold ? "sold" : "passed_in",
          priceCents: state.priceCents,
          leaderId: state.leaderId,
        },
      ])
    }

    case "withdraw": {
      if (state.status !== "scheduled") return reject("lot_not_open")
      if (!command.reason.trim()) return reject("invalid_amount")
      return accept([{ type: "lot_withdrawn", seq: next(), at: now, actorId: command.actorId, reason: command.reason.trim() }])
    }

    case "extend": {
      if (state.status !== "open" && state.status !== "paused") return reject(state.status === "closed" ? "lot_closed" : "lot_not_open")
      if (state.status === "open" && now >= state.closesAt) return reject("lot_closed")
      const { byMs } = command
      if (!command.reason.trim() || !Number.isInteger(byMs) || byMs <= 0 || byMs > MAX_EXTEND_MS) return reject("invalid_extension")
      return accept([
        {
          type: "lot_extended",
          seq: next(),
          at: now,
          closesAt: state.closesAt + byMs,
          actorId: command.actorId,
          reason: command.reason.trim(),
        },
      ])
    }

    case "void_bid": {
      if (state.status !== "open" && state.status !== "paused") return reject(state.status === "closed" ? "lot_closed" : "lot_not_open")
      if (!twoPeople(command) || !command.reason.trim()) return reject("invalid_void")
      const target = command.bids.find((b) => b.seq === command.voidSeq)
      if (!target) return reject("invalid_void")
      const position = recomputePosition(
        state.config,
        command.bids.filter((b) => b.seq !== command.voidSeq),
      )
      return accept([
        {
          type: "bid_voided",
          seq: next(),
          at: now,
          actorId: command.actorId,
          approverId: command.approverId,
          reason: command.reason.trim(),
          voidedSeq: target.seq,
          bidderId: target.bidderId,
          ...position,
        },
      ])
    }

    case "void_lot": {
      if (state.status !== "open" && state.status !== "paused" && state.status !== "closed") return reject("lot_not_open")
      if (!twoPeople(command) || !command.reason.trim()) return reject("invalid_void")
      return accept([
        {
          type: "lot_voided",
          seq: next(),
          at: now,
          actorId: command.actorId,
          approverId: command.approverId,
          reason: command.reason.trim(),
        },
      ])
    }

    case "place_bid":
      return decideBid(state, command.bidder, command.maxCents, now)
  }

  function accept(events: LotEvent[]): Decision {
    return { ok: true, events }
  }
  function reject(reason: RejectReason): Decision {
    return { ok: false, reason, events: [] }
  }
}

/** A void needs a requester and a different approver. */
function twoPeople(c: { actorId: string; approverId: string }): boolean {
  return Boolean(c.actorId) && Boolean(c.approverId) && c.actorId !== c.approverId
}

/** Who leads, at what price, and the private runner-up maximum. */
export interface BidPosition {
  priceCents: Cents | null
  leaderId: string | null
  leaderMaxCents: Cents | null
  leaderSeq: number | null
  runnerUpMaxCents: Cents | null
}

const NO_BIDS: BidPosition = { priceCents: null, leaderId: null, leaderMaxCents: null, leaderSeq: null, runnerUpMaxCents: null }

/** Applies one accepted maximum to a position (the proxy rules; validation happens before). */
export function applyBid(config: LotConfig, pos: BidPosition, bidderId: string, maxCents: Cents, seq: number): BidPosition {
  let leaderId: string
  let leaderMaxCents: Cents
  let leaderSeq: number
  let runnerUpMaxCents: Cents | null

  if (pos.leaderId === null || pos.leaderMaxCents === null) {
    // First bid.
    leaderId = bidderId
    leaderMaxCents = maxCents
    leaderSeq = seq
    runnerUpMaxCents = null
  } else if (pos.leaderId === bidderId) {
    // Leader raising their own maximum.
    leaderId = pos.leaderId
    leaderMaxCents = maxCents
    leaderSeq = seq
    runnerUpMaxCents = pos.runnerUpMaxCents
  } else if (maxCents > pos.leaderMaxCents) {
    // New leader; the old leader's maximum becomes the runner-up.
    leaderId = bidderId
    leaderMaxCents = maxCents
    leaderSeq = seq
    runnerUpMaxCents = pos.leaderMaxCents
  } else {
    // Lower or equal maximum: the leader stays (earlier maximum wins ties).
    leaderId = pos.leaderId
    leaderMaxCents = pos.leaderMaxCents
    leaderSeq = pos.leaderSeq ?? seq
    runnerUpMaxCents = Math.max(pos.runnerUpMaxCents ?? 0, maxCents)
  }

  let priceCents = proxyPrice(config, leaderMaxCents, runnerUpMaxCents)
  // Never move the price backwards.
  if (pos.priceCents !== null && priceCents < pos.priceCents) priceCents = pos.priceCents
  return { priceCents, leaderId, leaderMaxCents, leaderSeq, runnerUpMaxCents }
}

/** The position the standing bids give on their own, as if voided bids were never placed. */
export function recomputePosition(config: LotConfig, bids: readonly StandingBid[]): BidPosition {
  return [...bids]
    .sort((a, b) => a.seq - b.seq)
    .reduce((pos, b) => applyBid(config, pos, b.bidderId, b.maxCents, b.seq), NO_BIDS)
}

/** Accepted bids not yet voided, in order. */
export function standingBids(events: readonly LotEvent[]): StandingBid[] {
  const bids = new Map<number, StandingBid>()
  for (const e of events) {
    if (e.type === "bid_accepted") bids.set(e.seq, { seq: e.seq, bidderId: e.bidderId, maxCents: e.maxCents })
    else if (e.type === "bid_voided") bids.delete(e.voidedSeq)
  }
  return [...bids.values()].sort((a, b) => a.seq - b.seq)
}

function decideBid(state: LotState, bidder: BidderContext, maxCents: Cents, now: EpochMs): Decision {
  const { config } = state
  const seq = state.lastSeq + 1

  const rejection = validateBid(state, bidder, maxCents, now)
  if (rejection) {
    return {
      ok: false,
      reason: rejection,
      events: [{ type: "bid_rejected", seq, at: now, bidderId: bidder.bidderId, maxCents, reason: rejection }],
    }
  }

  const { priceCents, leaderId, leaderMaxCents, leaderSeq, runnerUpMaxCents } = applyBid(config, state, bidder.bidderId, maxCents, seq) as {
    priceCents: Cents
    leaderId: string
    leaderMaxCents: Cents
    leaderSeq: number
    runnerUpMaxCents: Cents | null
  }

  const events: LotEvent[] = [
    {
      type: "bid_accepted",
      seq,
      at: now,
      bidderId: bidder.bidderId,
      maxCents,
      priceCents,
      leaderId,
      leaderMaxCents,
      leaderSeq,
      runnerUpMaxCents,
    },
  ]

  if (state.closesAt - now < config.softCloseMs) {
    events.push({ type: "lot_extended", seq: seq + 1, at: now, closesAt: now + config.softCloseMs })
  }

  return { ok: true, events }
}

/**
 * Second-price proxy rule: the leader pays one increment above the runner-up's
 * maximum, capped at their own maximum (equal maximums: that amount). With no
 * runner-up they pay the opening price. A leading maximum at or above the
 * reserve lifts the price to at least the reserve.
 */
export function proxyPrice(config: LotConfig, leaderMaxCents: Cents, runnerUpMaxCents: Cents | null): Cents {
  let price =
    runnerUpMaxCents === null
      ? config.startCents
      : Math.min(leaderMaxCents, runnerUpMaxCents + incrementAt(config.increments, runnerUpMaxCents))
  const reserve = config.reserveCents
  if (reserve !== null && leaderMaxCents >= reserve && price < reserve) price = reserve
  return price
}

function validateBid(state: LotState, bidder: BidderContext, maxCents: Cents, now: EpochMs): RejectReason | null {
  if (state.status === "closed") return "lot_closed"
  if (state.status !== "open") return "lot_not_open"
  if (now >= state.closesAt) return "lot_closed"
  if (!Number.isInteger(maxCents) || maxCents <= 0 || maxCents % 100 !== 0) return "invalid_amount"
  if (!bidder.approvedForSale) return "not_approved"
  if (bidder.connectedToVendor || bidder.bidderId === state.config.vendorId) return "vendor_connected"
  if (maxCents > bidder.limitCents) return "over_limit"
  if (state.leaderId === bidder.bidderId) {
    if (state.leaderMaxCents !== null && maxCents <= state.leaderMaxCents) return "must_raise_maximum"
    return null
  }
  if (maxCents < minimumNextBid(state)) return "below_minimum"
  return null
}

export function evolve(state: LotState, event: LotEvent): LotState {
  if (event.seq !== state.lastSeq + 1) {
    throw new Error(`Event out of order: expected seq ${state.lastSeq + 1}, got ${event.seq}`)
  }
  const base = { ...state, lastSeq: event.seq }
  switch (event.type) {
    case "lot_opened":
      return { ...base, status: "open" }
    case "bid_accepted":
      return {
        ...base,
        priceCents: event.priceCents,
        leaderId: event.leaderId,
        leaderMaxCents: event.leaderMaxCents,
        leaderSeq: event.leaderSeq,
        runnerUpMaxCents: event.runnerUpMaxCents,
        bidCount: state.bidCount + 1,
      }
    case "bid_rejected":
      return base
    case "lot_extended":
      return { ...base, closesAt: event.closesAt }
    case "lot_paused":
      return { ...base, status: "paused", pausedAt: event.pausedFrom ?? event.at, pausedBy: event.actorId }
    case "lot_resumed":
      return { ...base, status: "open", pausedAt: null, pausedBy: null, closesAt: event.closesAt }
    case "lot_closed":
      return { ...base, status: "closed", outcome: event.outcome }
    case "lot_withdrawn":
      return { ...base, status: "withdrawn" }
    case "bid_voided":
      return {
        ...base,
        priceCents: event.priceCents,
        leaderId: event.leaderId,
        leaderMaxCents: event.leaderMaxCents,
        leaderSeq: event.leaderSeq,
        runnerUpMaxCents: event.runnerUpMaxCents,
        bidCount: Math.max(0, state.bidCount - 1),
      }
    case "lot_voided":
      return { ...base, status: "withdrawn", outcome: null, pausedAt: null, pausedBy: null }
  }
}

export function replay(initial: LotState, events: readonly LotEvent[]): LotState {
  return events.reduce(evolve, initial)
}

/**
 * Independent audit: walks the log, re-decides every recorded command from the
 * state before it, and reports any event the engine would not have produced.
 * Bidder eligibility is taken as recorded (it was checked against data outside the lot).
 */
export function verifyLog(initial: LotState, events: readonly LotEvent[]): string[] {
  const problems: string[] = []
  let state = initial
  const standing = new Map<number, StandingBid>()
  let i = 0
  while (i < events.length) {
    const event = events[i]
    if (event.type === "bid_rejected") {
      // Audit record only: it never changes price or leader.
      state = evolve(state, event)
      i += 1
      continue
    }
    const command = commandFor(event, state, [...standing.values()].sort((a, b) => a.seq - b.seq))
    if (command) {
      const decision = decide(state, command, event.at)
      const expected = decision.events
      const actual = events.slice(i, i + Math.max(expected.length, 1))
      if (canonicalJson(expected) !== canonicalJson(actual)) {
        problems.push(`seq ${event.seq}: log does not match engine decision`)
        return problems
      }
      for (const e of actual) {
        state = evolve(state, e)
        if (e.type === "bid_accepted") standing.set(e.seq, { seq: e.seq, bidderId: e.bidderId, maxCents: e.maxCents })
        else if (e.type === "bid_voided") standing.delete(e.voidedSeq)
      }
      i += actual.length
    } else {
      // A soft-close lot_extended is only valid as part of a bid decision, which consumes it above.
      problems.push(`seq ${event.seq}: unexpected ${event.type} event`)
      return problems
    }
  }
  return problems
}

const RECORDED_ELIGIBLE = (bidderId: string): BidderContext => ({
  bidderId,
  approvedForSale: true,
  limitCents: Number.MAX_SAFE_INTEGER,
  connectedToVendor: false,
})

function commandFor(event: LotEvent, state: LotState, standing: StandingBid[]): Command | null {
  switch (event.type) {
    case "lot_opened":
      return { type: "open" }
    case "bid_accepted":
      return { type: "place_bid", bidder: RECORDED_ELIGIBLE(event.bidderId), maxCents: event.maxCents }
    case "bid_rejected":
      // Rejections are audit records; re-deciding them needs the eligibility data of the time.
      return null
    case "lot_paused":
      return event.pausedFrom === undefined
        ? { type: "pause", actorId: event.actorId, reason: event.reason }
        : { type: "pause", actorId: event.actorId, reason: event.reason, effectiveFrom: event.pausedFrom }
    case "lot_resumed":
      return { type: "resume", actorId: event.actorId, reason: event.reason }
    case "lot_closed":
      return { type: "close" }
    case "lot_withdrawn":
      return { type: "withdraw", actorId: event.actorId, reason: event.reason }
    case "lot_extended":
      // Staff extensions carry who and why; soft-close extensions belong to a bid.
      return event.actorId === undefined
        ? null
        : { type: "extend", actorId: event.actorId, reason: event.reason ?? "", byMs: event.closesAt - state.closesAt }
    case "bid_voided":
      return {
        type: "void_bid",
        actorId: event.actorId,
        approverId: event.approverId,
        reason: event.reason,
        voidSeq: event.voidedSeq,
        bids: standing,
      }
    case "lot_voided":
      return { type: "void_lot", actorId: event.actorId, approverId: event.approverId, reason: event.reason }
  }
}

/** Public view of a lot: never exposes the leader's maximum. */
export function publicView(state: LotState, viewerId?: string) {
  return {
    lotId: state.config.lotId,
    status: state.status,
    currency: state.config.currency,
    priceCents: state.priceCents,
    minimumNextBidCents: minimumNextBid(state),
    reserveMet: state.config.reserveCents === null ? null : reserveMet(state),
    closesAt: state.closesAt,
    bidCount: state.bidCount,
    seq: state.lastSeq,
    youLead: viewerId !== undefined && state.leaderId === viewerId,
    outcome: state.outcome,
    /** True when the platform watchdog (not the auctioneer) paused bidding. */
    pausedByPlatform: state.status === "paused" && state.pausedBy === WATCHDOG_ACTOR_ID,
  }
}
