/**
 * Postgres-backed store for the auction engine.
 *
 * Every command for a lot runs in one transaction that:
 *   1. takes the lot's row lock (SELECT ... FOR UPDATE), which serialises all bids on that lot;
 *   2. reads the database clock (the single source of time);
 *   3. asks the pure engine to decide;
 *   4. appends the events with sequence numbers and a hash chain;
 *   5. updates the lot projection and writes outbox messages for real-time fan-out;
 *   6. commits; only then does the caller learn the result.
 *
 * Server-side only: needs a direct Postgres connection (never the browser).
 */
import type { Pool, PoolClient } from "pg"
import { createLot, decide, evolve, publicView, standingBids } from "./engine"
import { chainHash } from "./hash"
import type { BidderContext, Command, Decision, EpochMs, LotConfig, LotEvent, LotState, RejectReason } from "./types"

export interface CommandResult {
  ok: boolean
  reason?: RejectReason
  lot: ReturnType<typeof publicView>
  /** True when this result was replayed from an earlier request with the same idempotency key. */
  duplicate?: boolean
}

export class LotNotFoundError extends Error {
  constructor(lotId: string) {
    super(`Lot ${lotId} not found`)
  }
}

/** The idempotency key was already used by a different bidder, lot or amount. */
export class IdempotencyConflictError extends Error {
  constructor() {
    super("Idempotency key already used for a different request")
  }
}

export async function createEngineLot(
  pool: Pool | PoolClient,
  input: { config: LotConfig; opensAt: EpochMs; closesAt: EpochMs; saleEventId?: string | null; tenantId?: string | null },
): Promise<LotState> {
  const state = createLot(input.config, input.opensAt, input.closesAt)
  await pool.query(
    `insert into public.engine_lots (lot_id, sale_event_id, tenant_id, config, state, initial_state)
     values ($1, $2, $3, $4, $5, $5)`,
    [input.config.lotId, input.saleEventId ?? null, input.tenantId ?? null, input.config, state],
  )
  return state
}

/** Places a bid (a maximum). Eligibility comes from the bidder's approved sale registration. */
export async function placeBid(
  pool: Pool,
  input: { lotId: string; bidderId: string; maxCents: number; idempotencyKey: string },
): Promise<CommandResult> {
  return withLotLock(pool, input.lotId, async (client, row, now) => {
    const previous = await client.query<{ result: CommandResult; lot_id: string; bidder_id: string; max_cents: string }>(
      `select result, lot_id, bidder_id, max_cents from public.bid_commands where idempotency_key = $1`,
      [input.idempotencyKey],
    )
    if (previous.rowCount) {
      const p = previous.rows[0]
      if (p.lot_id !== input.lotId || p.bidder_id !== input.bidderId || Number(p.max_cents) !== input.maxCents) {
        throw new IdempotencyConflictError()
      }
      return { result: { ...p.result, duplicate: true }, events: [] }
    }

    const bidder = await loadBidderContext(client, row, input.bidderId)
    const decision = decide(row.state, { type: "place_bid", bidder, maxCents: input.maxCents }, now)
    return {
      decision,
      after: async (result) => {
        await client.query(
          `insert into public.bid_commands (idempotency_key, lot_id, bidder_id, max_cents, result) values ($1, $2, $3, $4, $5)`,
          [input.idempotencyKey, input.lotId, input.bidderId, input.maxCents, result],
        )
      },
      viewerId: input.bidderId,
    }
  })
}

/** Open, close, pause, resume, extend, withdraw or void a lot (scheduler or audited admin action). */
export async function runLotCommand(
  pool: Pool,
  lotId: string,
  command: Exclude<Command, { type: "place_bid" } | { type: "void_bid" }>,
): Promise<CommandResult> {
  return withLotLock(pool, lotId, async (_client, row, now) => ({ decision: decide(row.state, command, now) }))
}

/**
 * Retracts one accepted bid (two-person approved). The standing bids are read from the log
 * under the lot lock, so the recomputed position is exactly what replaying the log gives.
 */
export async function voidBid(
  pool: Pool,
  lotId: string,
  input: { actorId: string; approverId: string; reason: string; voidSeq: number },
): Promise<CommandResult> {
  return withLotLock(pool, lotId, async (client, row, now) => {
    const { rows } = await client.query<{ payload: LotEvent }>(
      `select payload from public.lot_events where lot_id = $1 and type in ('bid_accepted', 'bid_voided') order by seq`,
      [lotId],
    )
    const bids = standingBids(rows.map((r) => r.payload))
    return { decision: decide(row.state, { type: "void_bid", ...input, bids }, now) }
  })
}

/**
 * Pauses a lot. With `effectiveFrom` (outage recovery) the pause is backdated, but never to
 * before the lot's last recorded change: a bid the engine accepted stays inside open time.
 */
export async function pauseLot(
  pool: Pool,
  lotId: string,
  input: { actorId: string; reason: string; effectiveFrom?: EpochMs },
): Promise<CommandResult> {
  return withLotLock(pool, lotId, async (client, row, now) => {
    let effectiveFrom = input.effectiveFrom
    if (effectiveFrom !== undefined) {
      const last = await client.query<{ at_ms: string | null }>(
        `select (extract(epoch from max(occurred_at)) * 1000)::bigint as at_ms
           from public.lot_events where lot_id = $1 and type <> 'bid_rejected'`,
        [lotId],
      )
      const lastChange = last.rows[0]?.at_ms ? Number(last.rows[0].at_ms) : null
      if (lastChange !== null) effectiveFrom = Math.max(effectiveFrom, lastChange)
    }
    const command = { type: "pause" as const, actorId: input.actorId, reason: input.reason, effectiveFrom }
    if (effectiveFrom === undefined) delete (command as { effectiveFrom?: number }).effectiveFrom
    return { decision: decide(row.state, command, now) }
  })
}

export async function readLotEvents(pool: Pool, lotId: string) {
  const { rows } = await pool.query<{ payload: LotEvent; prev_hash: string; hash: string }>(
    `select payload, prev_hash, hash from public.lot_events where lot_id = $1 order by seq`,
    [lotId],
  )
  return rows.map((r) => ({ event: r.payload, prevHash: r.prev_hash, hash: r.hash }))
}

export async function readLot(pool: Pool, lotId: string): Promise<LotState> {
  const { rows } = await pool.query<{ state: LotState }>(`select state from public.engine_lots where lot_id = $1`, [lotId])
  if (!rows.length) throw new LotNotFoundError(lotId)
  return rows[0].state
}

// ---------------------------------------------------------------------------

interface LotRow {
  lot_id: string
  sale_event_id: string | null
  state: LotState
  last_hash: string
}

type Work =
  | { result: CommandResult; events: [] }
  | {
      decision: Decision
      after?: (result: CommandResult) => Promise<void>
      viewerId?: string
    }

async function withLotLock(
  pool: Pool,
  lotId: string,
  work: (client: PoolClient, row: LotRow, now: EpochMs) => Promise<Work>,
): Promise<CommandResult> {
  const client = await pool.connect()
  try {
    await client.query("begin")
    const locked = await client.query<LotRow>(
      `select lot_id, sale_event_id, state, last_hash from public.engine_lots where lot_id = $1 for update`,
      [lotId],
    )
    if (!locked.rowCount) throw new LotNotFoundError(lotId)
    const row = locked.rows[0]
    const clock = await client.query<{ now_ms: string }>(
      `select (extract(epoch from clock_timestamp()) * 1000)::bigint as now_ms`,
    )
    const now = Number(clock.rows[0].now_ms)

    const outcome = await work(client, row, now)
    if ("result" in outcome) {
      await client.query("commit")
      return outcome.result
    }

    const { decision } = outcome
    let state = row.state
    let prevHash = row.last_hash
    for (const event of decision.events) {
      state = evolve(state, event)
      const hash = chainHash(lotId, prevHash, event)
      await client.query(
        `insert into public.lot_events (lot_id, seq, type, actor_id, payload, occurred_at, prev_hash, hash)
         values ($1, $2, $3, $4, $5, to_timestamp($6 / 1000.0), $7, $8)`,
        [lotId, event.seq, event.type, actorOf(event), event, event.at, prevHash, hash],
      )
      prevHash = hash
    }

    if (decision.events.length) {
      await client.query(
        `update public.engine_lots set state = $2, last_seq = $3, last_hash = $4, updated_at = now() where lot_id = $1`,
        [lotId, state, state.lastSeq, prevHash],
      )
      // Public update for real-time fan-out: no maximums, no bidder identities.
      await client.query(`insert into public.engine_outbox (topic, payload) values ($1, $2)`, [
        `lot:${lotId}`,
        { ...publicView(state), youLead: undefined, events: decision.events.map((e) => ({ seq: e.seq, type: e.type })) },
      ])
    }

    const result: CommandResult = decision.ok
      ? { ok: true, lot: publicView(state, outcome.viewerId) }
      : { ok: false, reason: decision.reason, lot: publicView(state, outcome.viewerId) }
    if (outcome.after) await outcome.after(result)

    await client.query("commit")
    return result
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

async function loadBidderContext(client: PoolClient, row: LotRow, bidderId: string): Promise<BidderContext> {
  const vendorId = row.state.config.vendorId
  const { rows } = await client.query<{ status: string; limit_cents: string; connected: boolean }>(
    `select status, limit_cents, ($3::text = any(connected_vendor_ids::text[])) as connected
       from public.sale_registrations
      where sale_event_id = $1 and user_id = $2`,
    [row.sale_event_id, bidderId, vendorId],
  )
  const reg = rows[0]
  return {
    bidderId,
    approvedForSale: reg?.status === "approved",
    limitCents: reg ? Number(reg.limit_cents) : 0,
    connectedToVendor: reg?.connected ?? false,
  }
}

function actorOf(event: LotEvent): string | null {
  switch (event.type) {
    case "bid_accepted":
    case "bid_rejected":
      return event.bidderId
    case "lot_paused":
    case "lot_resumed":
    case "lot_withdrawn":
    case "bid_voided":
    case "lot_voided":
      return event.actorId
    case "lot_extended":
      return event.actorId ?? null
    default:
      return null
  }
}
