/**
 * Live control room: what staff see and do while a sale is running.
 *
 * - Single-admin commands, each with a typed reason and an audit_log entry: pause, resume,
 *   extend a lot's close, pause or resume every lot in the sale, and message the sale's bidders.
 * - Two-person commands: retracting an accepted bid and voiding a lot after opening. One admin
 *   requests with a reason; a different admin approves (the engine and the database both refuse
 *   self-approval); only then does the engine run the command. Requests lapse after two hours.
 *
 * Server-only.
 */
import type { Pool, PoolClient } from "pg"
import { publicView, standingBids } from "@/lib/auction/engine"
import { pauseLot, runLotCommand, voidBid, type CommandResult } from "@/lib/auction/store"
import { type LotEvent, type LotState, type RejectReason, MAX_EXTEND_MS, WATCHDOG_ACTOR_ID } from "@/lib/auction/types"
import { audit, notify } from "@/lib/notify/notifications"

export class ControlRoomError extends Error {}

export interface Admin {
  id: string
  name: string
}

const MIN_REASON = 5

function reasonOf(raw: string): string {
  const r = raw.trim()
  if (r.length < MIN_REASON) throw new ControlRoomError("Give a reason (at least a few words); it goes in the audit log")
  if (r.length > 500) throw new ControlRoomError("Keep the reason under 500 characters")
  return r
}

const REJECT_TEXT: Partial<Record<RejectReason, string>> = {
  lot_not_open: "The lot isn't in a state that allows this any more",
  lot_closed: "The lot has closed",
  invalid_extension: "Extensions must be between 1 minute and 24 hours",
  invalid_void: "That bid can't be retracted (already retracted, or not on this lot)",
}

function engineError(result: CommandResult): ControlRoomError {
  return new ControlRoomError(REJECT_TEXT[result.reason!] ?? `The auction engine refused: ${result.reason}`)
}

// ---------------------------------------------------------------------------
// Reading

export interface ControlBid {
  seq: number
  at: number
  bidderName: string
  paddle: number | null
  priceCents: number
  voided: boolean
}

export interface ControlLot {
  id: string
  lotNumber: number
  horseName: string
  vendorName: string
  reserveCents: number | null
  state: LotState | null
  view: ReturnType<typeof publicView> | null
  leader: { name: string; paddle: number | null } | null
  pausedByPlatform: boolean
  bids: ControlBid[]
}

export interface ApprovalView {
  id: string
  kind: "void_bid" | "void_lot"
  lotId: string
  lotNumber: number
  horseName: string
  saleId: string
  saleName: string
  bidSeq: number | null
  bidLabel: string | null
  reason: string
  requestedBy: { id: string; name: string }
  requestedAt: Date
  expiresAt: Date
  status: "pending" | "approved" | "rejected" | "cancelled" | "failed"
  decidedBy: string | null
  decidedAt: Date | null
  decisionNote: string | null
  result: Record<string, unknown> | null
}

export interface Announcement {
  id: string
  body: string
  createdAt: Date
  by: string
}

export interface ControlRoom {
  sale: { id: string; name: string; slug: string; status: string }
  lots: ControlLot[]
  approvals: ApprovalView[]
  announcements: Announcement[]
  serverNow: number
}

/** Requests nobody decided in time are closed so a fresh one can be made. */
async function expireStale(db: Pool | PoolClient) {
  await db.query(
    `update admin_approvals set status = 'cancelled', decided_at = now(), decision_note = 'Expired before anyone approved it'
      where status = 'pending' and expires_at < now()`,
  )
}

export async function controlRoom(pool: Pool, saleId: string): Promise<ControlRoom | null> {
  const sale = await pool.query<{ id: string; name: string; slug: string; status: string }>(
    `select id, name, slug, status from sale_events where id = $1`,
    [saleId],
  )
  if (!sale.rowCount) return null
  await expireStale(pool)

  const [lots, bids, approvals, announcements, clock] = await Promise.all([
    pool.query<{
      id: string
      lot_number: number
      horse: string
      vendor: string
      reserve_cents: string | null
      state: LotState | null
      leader_name: string | null
      leader_paddle: number | null
    }>(
      `select l.id, l.lot_number, h.name as horse, s.display_name as vendor, l.reserve_cents, e.state,
              lu.name as leader_name, lr.paddle_number as leader_paddle
         from lots l
         join horses h on h.id = l.horse_id
         join seller_accounts s on s.id = h.seller_account_id
         left join engine_lots e on e.lot_id = l.id
         left join "user" lu on lu.id::text = e.state->>'leaderId'
         left join sale_registrations lr on lr.sale_event_id = l.sale_event_id and lr.user_id::text = e.state->>'leaderId'
        where l.sale_event_id = $1
        order by l.lot_number`,
      [saleId],
    ),
    pool.query<{ lot_id: string; seq: string; at: Date; price: string; bidder: string; name: string | null; paddle: number | null; voided: boolean }>(
      `select * from (
         select ev.lot_id, ev.seq, ev.occurred_at as at, ev.payload->>'priceCents' as price, ev.payload->>'bidderId' as bidder,
                u.name, r.paddle_number as paddle,
                exists (select 1 from lot_events v where v.lot_id = ev.lot_id and v.type = 'bid_voided'
                         and (v.payload->>'voidedSeq')::bigint = ev.seq) as voided,
                row_number() over (partition by ev.lot_id order by ev.seq desc) as n
           from lot_events ev
           join lots l on l.id = ev.lot_id
           left join "user" u on u.id::text = ev.payload->>'bidderId'
           left join sale_registrations r on r.sale_event_id = l.sale_event_id and r.user_id::text = ev.payload->>'bidderId'
          where l.sale_event_id = $1 and ev.type = 'bid_accepted'
       ) b where n <= 8 order by lot_id, seq desc`,
      [saleId],
    ),
    listApprovals(pool, { saleId, limit: 30 }),
    pool.query<{ id: string; body: string; created_at: Date; by: string }>(
      `select a.id, a.body, a.created_at, u.name as by from sale_announcements a join "user" u on u.id = a.created_by
        where a.sale_event_id = $1 order by a.created_at desc limit 5`,
      [saleId],
    ),
    pool.query<{ now_ms: string }>(`select (extract(epoch from clock_timestamp()) * 1000)::bigint as now_ms`),
  ])

  const bidsByLot = new Map<string, ControlBid[]>()
  for (const b of bids.rows) {
    const list = bidsByLot.get(b.lot_id) ?? []
    list.push({
      seq: Number(b.seq),
      at: new Date(b.at).getTime(),
      bidderName: b.name ?? "Unknown bidder",
      paddle: b.paddle,
      priceCents: Number(b.price),
      voided: b.voided,
    })
    bidsByLot.set(b.lot_id, list)
  }

  return {
    sale: sale.rows[0],
    lots: lots.rows.map((l) => ({
      id: l.id,
      lotNumber: l.lot_number,
      horseName: l.horse,
      vendorName: l.vendor,
      reserveCents: l.reserve_cents === null ? null : Number(l.reserve_cents),
      state: l.state,
      view: l.state ? publicView(l.state) : null,
      leader: l.state?.leaderId ? { name: l.leader_name ?? "Unknown bidder", paddle: l.leader_paddle } : null,
      pausedByPlatform: l.state?.status === "paused" && l.state.pausedBy === WATCHDOG_ACTOR_ID,
      bids: bidsByLot.get(l.id) ?? [],
    })),
    approvals,
    announcements: announcements.rows.map((a) => ({ id: a.id, body: a.body, createdAt: a.created_at, by: a.by })),
    serverNow: Number(clock.rows[0].now_ms),
  }
}

export async function listApprovals(
  db: Pool | PoolClient,
  opts: { saleId?: string; pendingOnly?: boolean; limit?: number } = {},
): Promise<ApprovalView[]> {
  const { rows } = await db.query<{
    id: string
    kind: ApprovalView["kind"]
    lot_id: string
    lot_number: number
    horse: string
    sale_id: string
    sale_name: string
    bid_seq: string | null
    bid_price: string | null
    bid_name: string | null
    bid_paddle: number | null
    reason: string
    requested_by: string
    requester: string
    requested_at: Date
    expires_at: Date
    status: ApprovalView["status"]
    decider: string | null
    decided_at: Date | null
    decision_note: string | null
    result: Record<string, unknown> | null
  }>(
    `select a.id, a.kind, a.lot_id, l.lot_number, h.name as horse, se.id as sale_id, se.name as sale_name,
            a.bid_seq, b.payload->>'priceCents' as bid_price, bu.name as bid_name, br.paddle_number as bid_paddle,
            a.reason, a.requested_by, ru.name as requester, a.requested_at, a.expires_at, a.status,
            du.name as decider, a.decided_at, a.decision_note, a.result
       from admin_approvals a
       join lots l on l.id = a.lot_id
       join horses h on h.id = l.horse_id
       join sale_events se on se.id = l.sale_event_id
       join "user" ru on ru.id = a.requested_by
       left join "user" du on du.id = a.decided_by
       left join lot_events b on b.lot_id = a.lot_id and b.seq = a.bid_seq
       left join "user" bu on bu.id::text = b.payload->>'bidderId'
       left join sale_registrations br on br.sale_event_id = l.sale_event_id and br.user_id::text = b.payload->>'bidderId'
      where ($1::uuid is null or se.id = $1) and (not $2::boolean or a.status = 'pending')
      order by (a.status = 'pending') desc, a.requested_at desc
      limit $3`,
    [opts.saleId ?? null, opts.pendingOnly ?? false, opts.limit ?? 50],
  )
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    lotId: r.lot_id,
    lotNumber: r.lot_number,
    horseName: r.horse,
    saleId: r.sale_id,
    saleName: r.sale_name,
    bidSeq: r.bid_seq === null ? null : Number(r.bid_seq),
    bidLabel:
      r.bid_seq === null
        ? null
        : `bid #${r.bid_seq} by ${r.bid_name ?? "unknown"}${r.bid_paddle ? ` (paddle ${r.bid_paddle})` : ""}${r.bid_price ? `, price then ${formatAudCents(Number(r.bid_price))}` : ""}`,
    reason: r.reason,
    requestedBy: { id: r.requested_by, name: r.requester },
    requestedAt: r.requested_at,
    expiresAt: r.expires_at,
    status: r.status,
    decidedBy: r.decider,
    decidedAt: r.decided_at,
    decisionNote: r.decision_note,
    result: r.result,
  }))
}

export async function pendingApprovalCount(pool: Pool): Promise<number> {
  await expireStale(pool)
  const { rows } = await pool.query<{ n: number }>(`select count(*)::int as n from admin_approvals where status = 'pending'`)
  return rows[0].n
}

const formatAudCents = (c: number) =>
  new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 }).format(c / 100)

// ---------------------------------------------------------------------------
// Single-admin commands

async function lotInSale(pool: Pool, lotId: string): Promise<{ saleId: string; lotNumber: number; horse: string }> {
  const { rows } = await pool.query<{ sale_id: string; lot_number: number; horse: string }>(
    `select l.sale_event_id as sale_id, l.lot_number, h.name as horse
       from lots l join horses h on h.id = l.horse_id join engine_lots e on e.lot_id = l.id where l.id = $1`,
    [lotId],
  )
  if (!rows.length) throw new ControlRoomError("Lot not found, or the sale isn't published")
  return { saleId: rows[0].sale_id, lotNumber: rows[0].lot_number, horse: rows[0].horse }
}

export async function adminPause(pool: Pool, admin: Admin, lotId: string, rawReason: string) {
  const reason = reasonOf(rawReason)
  const lot = await lotInSale(pool, lotId)
  const result = await pauseLot(pool, lotId, { actorId: admin.id, reason })
  if (!result.ok) throw engineError(result)
  await audit(pool, { actorId: admin.id, action: "lot.pause", targetType: "lot", targetId: lotId, detail: { reason, saleId: lot.saleId } })
  return result
}

export async function adminResume(pool: Pool, admin: Admin, lotId: string, rawReason: string) {
  const reason = reasonOf(rawReason)
  const lot = await lotInSale(pool, lotId)
  const result = await runLotCommand(pool, lotId, { type: "resume", actorId: admin.id, reason })
  if (!result.ok) throw engineError(result)
  await audit(pool, {
    actorId: admin.id,
    action: "lot.resume",
    targetType: "lot",
    targetId: lotId,
    detail: { reason, saleId: lot.saleId, closesAt: result.lot.closesAt },
  })
  return result
}

export async function adminExtend(pool: Pool, admin: Admin, lotId: string, minutes: number, rawReason: string) {
  const reason = reasonOf(rawReason)
  const byMs = Math.round(minutes * 60_000)
  if (!Number.isFinite(minutes) || byMs < 60_000 || byMs > MAX_EXTEND_MS) throw new ControlRoomError("Extend by 1 minute to 24 hours")
  const lot = await lotInSale(pool, lotId)
  const result = await runLotCommand(pool, lotId, { type: "extend", actorId: admin.id, reason, byMs })
  if (!result.ok) throw engineError(result)
  await audit(pool, {
    actorId: admin.id,
    action: "lot.extend",
    targetType: "lot",
    targetId: lotId,
    detail: { reason, minutes, saleId: lot.saleId, closesAt: result.lot.closesAt },
  })
  return result
}

/** Pauses every open lot in the sale. Returns how many were paused. */
export async function pauseSale(pool: Pool, admin: Admin, saleId: string, rawReason: string): Promise<number> {
  const reason = reasonOf(rawReason)
  const { rows } = await pool.query<{ lot_id: string }>(
    `select lot_id from engine_lots where sale_event_id = $1 and state->>'status' = 'open'`,
    [saleId],
  )
  let paused = 0
  for (const { lot_id } of rows) {
    const r = await pauseLot(pool, lot_id, { actorId: admin.id, reason })
    if (r.ok) paused++
  }
  await audit(pool, { actorId: admin.id, action: "sale.pause_all", targetType: "sale", targetId: saleId, detail: { reason, paused } })
  return paused
}

/**
 * Resumes the sale's lots that staff paused. Lots the platform watchdog paused are left to
 * it: it resumes them once its checks pass, and resuming early would reopen bidding while
 * the fault may still be there.
 */
export async function resumeSale(pool: Pool, admin: Admin, saleId: string, rawReason: string): Promise<number> {
  const reason = reasonOf(rawReason)
  const { rows } = await pool.query<{ lot_id: string }>(
    `select lot_id from engine_lots
      where sale_event_id = $1 and state->>'status' = 'paused' and coalesce(state->>'pausedBy', '') <> $2`,
    [saleId, WATCHDOG_ACTOR_ID],
  )
  let resumed = 0
  for (const { lot_id } of rows) {
    const r = await runLotCommand(pool, lot_id, { type: "resume", actorId: admin.id, reason })
    if (r.ok) resumed++
  }
  await audit(pool, { actorId: admin.id, action: "sale.resume_all", targetType: "sale", targetId: saleId, detail: { reason, resumed } })
  return resumed
}

/**
 * Sends a message to everyone following the sale: a banner on every unfinished lot's live
 * screen (through the same real-time path as bids) and an in-app notification for each
 * approved bidder. No email, so a busy sale night doesn't flood inboxes.
 */
export async function announce(pool: Pool, admin: Admin, saleId: string, rawBody: string): Promise<{ lots: number; bidders: number }> {
  const body = rawBody.trim()
  if (!body) throw new ControlRoomError("Write the message first")
  if (body.length > 280) throw new ControlRoomError("Keep messages to 280 characters")
  const client = await pool.connect()
  try {
    await client.query("begin")
    const sale = await client.query<{ name: string }>(`select name from sale_events where id = $1`, [saleId])
    if (!sale.rowCount) throw new ControlRoomError("Sale not found")
    const ins = await client.query<{ id: string; created_at: Date }>(
      `insert into sale_announcements (sale_event_id, body, created_by) values ($1, $2, $3) returning id, created_at`,
      [saleId, body, admin.id],
    )
    const announcement = { id: ins.rows[0].id, body, at: new Date(ins.rows[0].created_at).getTime() }
    const lots = await client.query<{ lot_id: string; last_seq: string }>(
      `select lot_id, last_seq from engine_lots where sale_event_id = $1 and state->>'status' in ('scheduled', 'open', 'paused')`,
      [saleId],
    )
    for (const l of lots.rows) {
      // Carries the lot's current seq so clients don't mistake it for a newer lot state;
      // the browser shows `announcement` whatever the seq.
      await client.query(`insert into engine_outbox (topic, payload) values ($1, $2)`, [
        `lot:${l.lot_id}`,
        { lotId: l.lot_id, seq: Number(l.last_seq), announcement },
      ])
    }
    const bidders = await client.query<{ user_id: string }>(
      `select user_id from sale_registrations where sale_event_id = $1 and status = 'approved'`,
      [saleId],
    )
    for (const b of bidders.rows) {
      await notify(client, {
        userId: b.user_id,
        kind: "sale_message",
        title: `Message from HarnessBid: ${sale.rows[0].name}`,
        body,
        email: false,
        dedupeKey: `sale_message:${announcement.id}:${b.user_id}`,
      })
    }
    await audit(client, {
      actorId: admin.id,
      action: "sale.message",
      targetType: "sale",
      targetId: saleId,
      detail: { body, lots: lots.rowCount, bidders: bidders.rowCount },
    })
    await client.query("commit")
    return { lots: lots.rowCount ?? 0, bidders: bidders.rowCount ?? 0 }
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/** The latest message for a sale from the last 12 hours, for the live lot screen. */
export async function currentAnnouncement(pool: Pool, lotId: string): Promise<{ id: string; body: string; at: number } | null> {
  const { rows } = await pool.query<{ id: string; body: string; created_at: Date }>(
    `select a.id, a.body, a.created_at from sale_announcements a join lots l on l.sale_event_id = a.sale_event_id
      where l.id = $1 and a.created_at > now() - interval '12 hours' order by a.created_at desc limit 1`,
    [lotId],
  )
  const a = rows[0]
  return a ? { id: a.id, body: a.body, at: new Date(a.created_at).getTime() } : null
}

// ---------------------------------------------------------------------------
// Two-person commands

async function otherAdmins(db: Pool | PoolClient, adminId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(`select id from "user" where role = 'admin' and id <> $1`, [adminId])
  return rows.map((r) => r.id)
}

export async function requestBidVoid(pool: Pool, admin: Admin, lotId: string, bidSeq: number, rawReason: string): Promise<string> {
  const reason = reasonOf(rawReason)
  const lot = await lotInSale(pool, lotId)
  const state = (await pool.query<{ state: LotState }>(`select state from engine_lots where lot_id = $1`, [lotId])).rows[0].state
  if (state.status !== "open" && state.status !== "paused") {
    throw new ControlRoomError("Bids can only be retracted while the lot is open or paused; void the lot instead")
  }
  const events = await pool.query<{ payload: LotEvent }>(
    `select payload from lot_events where lot_id = $1 and type in ('bid_accepted', 'bid_voided') order by seq`,
    [lotId],
  )
  if (!standingBids(events.rows.map((r) => r.payload)).some((b) => b.seq === bidSeq)) {
    throw new ControlRoomError("That bid isn't standing on this lot (already retracted, or not a bid)")
  }
  return insertRequest(pool, admin, { kind: "void_bid", lotId, bidSeq, reason, label: `Lot ${lot.lotNumber}, ${lot.horse}`, saleId: lot.saleId })
}

export async function requestLotVoid(pool: Pool, admin: Admin, lotId: string, rawReason: string): Promise<string> {
  const reason = reasonOf(rawReason)
  const lot = await lotInSale(pool, lotId)
  const state = (await pool.query<{ state: LotState }>(`select state from engine_lots where lot_id = $1`, [lotId])).rows[0].state
  if (state.status === "scheduled") throw new ControlRoomError("The lot hasn't opened: withdraw it instead (no second approver needed)")
  if (state.status === "withdrawn") throw new ControlRoomError("The lot is already withdrawn")
  await assertSettlementVoidable(pool, lotId)
  return insertRequest(pool, admin, { kind: "void_lot", lotId, bidSeq: null, reason, label: `Lot ${lot.lotNumber}, ${lot.horse}`, saleId: lot.saleId })
}

async function assertSettlementVoidable(db: Pool | PoolClient, lotId: string) {
  const { rows } = await db.query<{ status: string }>(`select status from settlements where lot_id = $1`, [lotId])
  if (rows[0]?.status === "paid") {
    throw new ControlRoomError("The vendor has confirmed payment for this lot, so it can't be voided here; handle it as a dispute")
  }
}

async function insertRequest(
  pool: Pool,
  admin: Admin,
  r: { kind: "void_bid" | "void_lot"; lotId: string; bidSeq: number | null; reason: string; label: string; saleId: string },
): Promise<string> {
  await expireStale(pool)
  const client = await pool.connect()
  try {
    await client.query("begin")
    let id: string
    try {
      const ins = await client.query<{ id: string }>(
        `insert into admin_approvals (kind, lot_id, bid_seq, reason, requested_by) values ($1, $2, $3, $4, $5) returning id`,
        [r.kind, r.lotId, r.bidSeq, r.reason, admin.id],
      )
      id = ins.rows[0].id
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new ControlRoomError("There's already an open request for this; approve or cancel that one")
      throw error
    }
    const what = r.kind === "void_bid" ? `retract bid #${r.bidSeq} on ${r.label}` : `void ${r.label}`
    await audit(client, {
      actorId: admin.id,
      action: `approval.request.${r.kind}`,
      targetType: "lot",
      targetId: r.lotId,
      detail: { approvalId: id, bidSeq: r.bidSeq, reason: r.reason },
    })
    for (const other of await otherAdmins(client, admin.id)) {
      await notify(client, {
        userId: other,
        kind: "approval_needed",
        title: `Second approval needed: ${what}`,
        body: `${admin.name} asked to ${what}. Reason: ${r.reason}`,
        link: `/admin/sales/${r.saleId}/live`,
        lotId: r.lotId,
        email: false,
        dedupeKey: `approval_needed:${id}:${other}`,
      })
    }
    await client.query("commit")
    return id
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/**
 * Approves or rejects a request. Approval runs the engine command at once; if the engine
 * refuses (the lot moved on), the request is marked failed with the reason.
 */
export async function decideApproval(
  pool: Pool,
  admin: Admin,
  approvalId: string,
  decision: "approve" | "reject",
  rawNote = "",
): Promise<{ status: ApprovalView["status"]; message: string }> {
  const note = rawNote.trim() || null
  if (decision === "reject" && !note) throw new ControlRoomError("Say why you're rejecting it")
  await expireStale(pool)
  const client = await pool.connect()
  try {
    await client.query("begin")
    // The row lock makes a second approver wait, then see it's no longer pending.
    const { rows } = await client.query<{ kind: "void_bid" | "void_lot"; lot_id: string; bid_seq: string | null; reason: string; requested_by: string; status: string }>(
      `select kind, lot_id, bid_seq, reason, requested_by, status from admin_approvals where id = $1 for update`,
      [approvalId],
    )
    const req = rows[0]
    if (!req) throw new ControlRoomError("Request not found")
    if (req.status !== "pending") throw new ControlRoomError(`This request is already ${req.status}`)
    if (req.requested_by === admin.id) throw new ControlRoomError("A different admin has to approve or reject your own request")

    if (decision === "reject") {
      await client.query(
        `update admin_approvals set status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3 where id = $1`,
        [approvalId, admin.id, note],
      )
      await audit(client, { actorId: admin.id, action: `approval.reject.${req.kind}`, targetType: "lot", targetId: req.lot_id, detail: { approvalId, note } })
      await client.query("commit")
      return { status: "rejected", message: "Rejected" }
    }

    if (req.kind === "void_lot") await assertSettlementVoidable(client, req.lot_id)
    const input = { actorId: req.requested_by, approverId: admin.id, reason: req.reason }
    const result =
      req.kind === "void_bid"
        ? await voidBid(pool, req.lot_id, { ...input, voidSeq: Number(req.bid_seq) })
        : await runLotCommand(pool, req.lot_id, { type: "void_lot", ...input })

    if (!result.ok) {
      const why = REJECT_TEXT[result.reason!] ?? result.reason
      await client.query(
        `update admin_approvals set status = 'failed', decided_by = $2, decided_at = now(), decision_note = $3, result = $4 where id = $1`,
        [approvalId, admin.id, note, { ok: false, reason: result.reason }],
      )
      await audit(client, { actorId: admin.id, action: `approval.failed.${req.kind}`, targetType: "lot", targetId: req.lot_id, detail: { approvalId, reason: result.reason } })
      await client.query("commit")
      return { status: "failed", message: `Approved, but the engine refused: ${why}` }
    }

    if (req.kind === "void_lot") {
      await client.query(`update lots set status = 'withdrawn', withdrawn_reason = $2, withdrawn_by = $3 where id = $1`, [
        req.lot_id,
        `Voided: ${req.reason}`,
        req.requested_by,
      ])
      await client.query(
        `update settlements set status = 'cancelled', default_note = coalesce(default_note, $2) where lot_id = $1 and status <> 'paid'`,
        [req.lot_id, `Lot voided by HarnessBid: ${req.reason}`],
      )
    }
    await client.query(
      `update admin_approvals set status = 'approved', decided_by = $2, decided_at = now(), decision_note = $3, result = $4 where id = $1`,
      [approvalId, admin.id, note, { ok: true, seq: result.lot.seq, priceCents: result.lot.priceCents, status: result.lot.status }],
    )
    await audit(client, {
      actorId: admin.id,
      action: req.kind === "void_bid" ? "bid.void" : "lot.void",
      targetType: "lot",
      targetId: req.lot_id,
      detail: { approvalId, requestedBy: req.requested_by, bidSeq: req.bid_seq === null ? null : Number(req.bid_seq), reason: req.reason, note },
    })
    await client.query("commit")
    return { status: "approved", message: req.kind === "void_bid" ? "Bid retracted" : "Lot voided" }
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/** The requester can withdraw their own pending request. */
export async function cancelApproval(pool: Pool, admin: Admin, approvalId: string) {
  const { rows } = await pool.query<{ lot_id: string; kind: string }>(
    `update admin_approvals set status = 'cancelled', decided_at = now(), decision_note = 'Cancelled by the requester'
      where id = $1 and requested_by = $2 and status = 'pending' returning lot_id, kind`,
    [approvalId, admin.id],
  )
  if (!rows.length) throw new ControlRoomError("Only the admin who asked can cancel a pending request")
  await audit(pool, { actorId: admin.id, action: `approval.cancel.${rows[0].kind}`, targetType: "lot", targetId: rows[0].lot_id, detail: { approvalId } })
}

// ---------------------------------------------------------------------------
// Admin audit log

export interface AuditEntry {
  id: string
  at: Date
  actor: string | null
  action: string
  targetType: string
  targetId: string
  detail: Record<string, unknown>
}

export async function auditEntries(pool: Pool, opts: { action?: string; target?: string; limit?: number } = {}): Promise<AuditEntry[]> {
  const action = opts.action?.trim() || null
  const target = opts.target?.trim() || null
  const { rows } = await pool.query<{ id: string; created_at: Date; actor: string | null; action: string; target_type: string; target_id: string; detail: Record<string, unknown> }>(
    `select a.id, a.created_at, u.name as actor, a.action, a.target_type, a.target_id, a.detail
       from audit_log a left join "user" u on u.id = a.actor_id
      where ($1::text is null or a.action like $1 || '%') and ($2::text is null or a.target_id = $2)
      order by a.id desc limit $3`,
    [action, target, Math.min(opts.limit ?? 200, 1000)],
  )
  return rows.map((r) => ({
    id: r.id,
    at: r.created_at,
    actor: r.actor,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    detail: r.detail,
  }))
}
