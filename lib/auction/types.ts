/**
 * HarnessBid auction engine: domain types.
 *
 * Money is always integer cents (AUD unless the lot says otherwise).
 * Time is always epoch milliseconds taken from the server clock.
 */

export type Cents = number
export type EpochMs = number

/**
 * Actor id the platform watchdog uses when it pauses or resumes lots after a fault.
 * A fixed UUID because lot_events.actor_id is a uuid column; it matches no user.
 */
export const WATCHDOG_ACTOR_ID = "00000000-0000-4000-8000-0000000000a1"

/** Ascending bands: below `upToCents` (exclusive) the increment is `incrementCents`. Last band has upToCents = null. */
export interface IncrementBand {
  upToCents: Cents | null
  incrementCents: Cents
}
export type IncrementTable = readonly IncrementBand[]

export interface LotConfig {
  lotId: string
  currency: string
  startCents: Cents
  reserveCents: Cents | null
  increments: IncrementTable
  /** A bid inside this window before close pushes the close to now + window. */
  softCloseMs: number
  vendorId: string
}

export type LotStatus = "scheduled" | "open" | "paused" | "closed" | "withdrawn"
export type LotOutcome = "sold" | "passed_in"

export interface LotState {
  config: LotConfig
  status: LotStatus
  opensAt: EpochMs
  closesAt: EpochMs
  pausedAt: EpochMs | null
  /** Who paused the lot (absent on lots stored before this field existed). */
  pausedBy?: string | null
  priceCents: Cents | null
  leaderId: string | null
  leaderMaxCents: Cents | null
  /** Sequence of the event that set the leader's current maximum (earlier wins ties). */
  leaderSeq: number | null
  /** Highest maximum among bidders who are not leading (private). */
  runnerUpMaxCents: Cents | null
  bidCount: number
  lastSeq: number
  outcome: LotOutcome | null
}

/** What the platform knows about the bidder at the moment they bid. */
export interface BidderContext {
  bidderId: string
  approvedForSale: boolean
  limitCents: Cents
  connectedToVendor: boolean
}

export type Command =
  | { type: "open" }
  | { type: "place_bid"; bidder: BidderContext; maxCents: Cents }
  /**
   * `effectiveFrom` backdates the pause (outage recovery): the close is then extended by the
   * whole time since then. It may not be in the future, before opening, or at/after the close.
   */
  | { type: "pause"; actorId: string; reason: string; effectiveFrom?: EpochMs }
  | { type: "resume"; actorId: string; reason: string }
  | { type: "close" }
  /** Before opening only (SAL-4); after opening needs the two-person void flow. */
  | { type: "withdraw"; actorId: string; reason: string }
  /** Staff move the close later by `byMs` (open or paused lots). */
  | { type: "extend"; actorId: string; reason: string; byMs: number }
  /**
   * Two-person bid retraction. `bids` is every accepted bid still standing on the lot, in
   * order; the lot is recomputed from them without `voidSeq`.
   */
  | { type: "void_bid"; actorId: string; approverId: string; reason: string; voidSeq: number; bids: readonly StandingBid[] }
  /** Two-person void of the whole lot after opening, including a closed result. */
  | { type: "void_lot"; actorId: string; approverId: string; reason: string }

/** An accepted bid that hasn't been voided. */
export interface StandingBid {
  seq: number
  bidderId: string
  maxCents: Cents
}

/** The most an admin can move a close in one step. */
export const MAX_EXTEND_MS = 24 * 3_600_000

export type RejectReason =
  | "lot_not_open"
  | "lot_closed"
  | "invalid_amount"
  | "below_minimum"
  | "not_approved"
  | "over_limit"
  | "vendor_connected"
  | "must_raise_maximum"
  | "too_early"
  | "invalid_pause"
  | "invalid_extension"
  | "invalid_void"

interface EventBase {
  seq: number
  at: EpochMs
}

export type LotEvent =
  | (EventBase & { type: "lot_opened" })
  | (EventBase & {
      type: "bid_accepted"
      bidderId: string
      maxCents: Cents
      /** Resulting state, recorded so the log is self-describing and auditable. */
      priceCents: Cents
      leaderId: string
      leaderMaxCents: Cents
      leaderSeq: number
      runnerUpMaxCents: Cents | null
    })
  | (EventBase & { type: "bid_rejected"; bidderId: string; maxCents: Cents; reason: RejectReason })
  /** `actorId`/`reason` are present only when staff extended the close (not a soft close). */
  | (EventBase & { type: "lot_extended"; closesAt: EpochMs; actorId?: string; reason?: string })
  /** A retracted bid and the lot's recomputed position without it. */
  | (EventBase & {
      type: "bid_voided"
      actorId: string
      approverId: string
      reason: string
      voidedSeq: number
      bidderId: string
      priceCents: Cents | null
      leaderId: string | null
      leaderMaxCents: Cents | null
      leaderSeq: number | null
      runnerUpMaxCents: Cents | null
    })
  | (EventBase & { type: "lot_voided"; actorId: string; approverId: string; reason: string })
  | (EventBase & { type: "lot_withdrawn"; actorId: string; reason: string })
  /** `pausedFrom` is present only on backdated (outage) pauses. */
  | (EventBase & { type: "lot_paused"; actorId: string; reason: string; pausedFrom?: EpochMs })
  | (EventBase & { type: "lot_resumed"; actorId: string; reason: string; closesAt: EpochMs })
  | (EventBase & {
      type: "lot_closed"
      outcome: LotOutcome
      priceCents: Cents | null
      leaderId: string | null
    })

export type LotEventType = LotEvent["type"]

/**
 * Result of `decide`. Rejections still carry a `bid_rejected` event so that
 * every attempt is in the audit log; it does not change the lot's price.
 */
export type Decision =
  | { ok: true; events: LotEvent[] }
  | { ok: false; reason: RejectReason; events: LotEvent[] }
