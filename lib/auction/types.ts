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
  | (EventBase & { type: "lot_extended"; closesAt: EpochMs })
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
