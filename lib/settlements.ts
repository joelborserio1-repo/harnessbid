/**
 * Settlement under the facilitator model ("Option A").
 *
 *   lot closes sold  -> settlement opened: due in 2 business days, success fee recorded,
 *                       buyer and vendor told (payment details are never emailed)
 *   buyer            -> "I've paid"           (awaiting_payment -> buyer_reported_paid)
 *   vendor           -> "Payment received"    (-> paid; buyer prompted to start the HarnessWeb transfer)
 *   vendor, overdue  -> "Report non-payment"  (-> defaulted; buyer's bidding suspended, staff told)
 *
 * HarnessBid never receives or holds the sale money.
 */
import type { Pool, PoolClient } from "pg"
import { formatAud, paymentDueAt, successFeeCents } from "./fees"
import { audit, notify } from "./notify/notifications"

export class SettlementError extends Error {}

type Db = Pool | PoolClient
const CURSOR = "settlements"
/** Same reasoning as the lot notifier: read events only once they're safely committed. */
const SETTLE_MS = 2_000
export const PAYMENT_DETAILS_HOLD_MS = 48 * 3_600_000

// ---------------------------------------------------------------------------
// Worker step

/** Opens a settlement for every lot that closed sold. Returns how many events were read. */
export async function openSettlements(pool: Pool, opts: { batch?: number; settleMs?: number } = {}): Promise<number> {
  const client = await pool.connect()
  try {
    await client.query("begin")
    await client.query(`insert into worker_cursors (name, position) values ($1, 0) on conflict do nothing`, [CURSOR])
    const { rows: cur } = await client.query<{ position: string }>(`select position from worker_cursors where name = $1 for update`, [CURSOR])
    const { rows } = await client.query<{
      global_id: string
      lot_id: string
      payload: { outcome: string; priceCents: number | null; leaderId: string | null; at: number }
      sale_event_id: string
      vendor_id: string
      lot_number: number
      horse_name: string
      lot_status: string
    }>(
      `select ev.global_id, ev.lot_id, ev.payload, l.sale_event_id, s.owner_user_id as vendor_id, l.lot_number, h.name as horse_name,
              e.state->>'status' as lot_status
         from lot_events ev
         join engine_lots e on e.lot_id = ev.lot_id
         join lots l on l.id = ev.lot_id
         join horses h on h.id = l.horse_id
         join seller_accounts s on s.id = h.seller_account_id
        where ev.global_id > $1 and ev.type = 'lot_closed'
          and ev.recorded_at < now() - make_interval(secs => $3)
        order by ev.global_id
        limit $2`,
      [cur[0].position, opts.batch ?? 200, (opts.settleMs ?? SETTLE_MS) / 1000],
    )
    for (const e of rows) {
      const p = e.payload
      if (p.outcome !== "sold" || !p.leaderId || !p.priceCents) continue
      // Voided by two admins straight after closing: no sale, so nothing to settle.
      if (e.lot_status === "withdrawn") continue
      const closedAt = new Date(p.at)
      const dueAt = paymentDueAt(closedAt)
      const fee = successFeeCents(p.priceCents)
      const { rowCount } = await client.query(
        `insert into settlements (lot_id, sale_event_id, buyer_id, vendor_id, price_cents, closed_at, due_at, success_fee_cents)
         values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (lot_id) do nothing`,
        [e.lot_id, e.sale_event_id, p.leaderId, e.vendor_id, p.priceCents, closedAt, dueAt, fee],
      )
      if (!rowCount) continue
      const label = `Lot ${e.lot_number}, ${e.horse_name}`
      const due = dueLabel(dueAt)
      const { rowCount: hasDetails } = await client.query(`select 1 from vendor_payment_details where user_id = $1`, [e.vendor_id])
      const addDetails = hasDetails ? "" : " You haven't added the bank details buyers pay into yet: add them now under Payment details, or the buyer can't pay you."
      await notify(client, {
        userId: p.leaderId,
        kind: "settlement_buyer",
        title: `Pay for ${label} by ${due}`,
        body: `You bought ${label} for ${formatAud(p.priceCents)}. Pay the vendor directly by bank transfer by ${due}. The vendor's payment details are in your HarnessBid account under Purchases. HarnessBid never sends bank details by email, so ignore any email or text that gives you different details.`,
        link: "/account/purchases",
        lotId: e.lot_id,
        dedupeKey: `settlement_buyer:${e.lot_id}`,
      })
      await notify(client, {
        userId: e.vendor_id,
        kind: "settlement_vendor",
        title: `${label} sold: payment due by ${due}`,
        body: `${label} sold for ${formatAud(p.priceCents)}. The buyer pays you directly by ${due}. When the money is in your account, confirm it under Sales so the buyer can start the HarnessWeb transfer. Don't approve the transfer before you're paid. HarnessBid's success fee for this sale is ${formatAud(fee)} incl GST.${addDetails}`,
        link: "/account/sales",
        lotId: e.lot_id,
        dedupeKey: `settlement_vendor:${e.lot_id}`,
      })
    }
    if (rows.length) {
      await client.query(`update worker_cursors set position = $2, updated_at = now() where name = $1`, [CURSOR, rows[rows.length - 1].global_id])
    }
    await client.query("commit")
    return rows.length
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/** Once a settlement passes its due date unpaid, tells both parties (once). */
export async function sendOverdueNotices(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ lot_id: string; buyer_id: string; vendor_id: string; label: string; status: string }>(
    `update settlements st set overdue_notified_at = now()
       from lots l join horses h on h.id = l.horse_id
      where l.id = st.lot_id and st.status = 'awaiting_payment' and st.due_at < now() and st.overdue_notified_at is null
      returning st.lot_id, st.buyer_id, st.vendor_id, 'Lot ' || l.lot_number || ', ' || h.name as label, st.status`,
  )
  for (const r of rows) {
    await notify(pool, {
      userId: r.buyer_id,
      kind: "settlement_overdue",
      title: `Payment overdue: ${r.label}`,
      body: `Your payment for ${r.label} is overdue. Pay the vendor now and mark it paid under Purchases. If the vendor reports non-payment, your bidding is suspended on every HarnessBid sale.`,
      link: "/account/purchases",
      lotId: r.lot_id,
      dedupeKey: `settlement_overdue:${r.lot_id}:buyer`,
    })
    await notify(pool, {
      userId: r.vendor_id,
      kind: "settlement_overdue",
      title: `Buyer hasn't paid: ${r.label}`,
      body: `The buyer of ${r.label} hasn't marked the sale as paid. If you haven't received the money, you can report non-payment under Sales.`,
      link: "/account/sales",
      lotId: r.lot_id,
      dedupeKey: `settlement_overdue:${r.lot_id}:vendor`,
    })
  }
  return rows.length
}

export async function runSettlementStep(pool: Pool) {
  while ((await openSettlements(pool)) > 0) {
    // Catch up on a backlog before sleeping.
  }
  await sendOverdueNotices(pool)
  await applyDuePaymentDetails(pool)
}

// ---------------------------------------------------------------------------
// Buyer and vendor actions

interface LockedSettlement {
  lot_id: string
  buyer_id: string
  vendor_id: string
  status: string
  due_at: Date
  label: string
}

async function withSettlement<T>(pool: Pool, lotId: string, work: (c: PoolClient, s: LockedSettlement) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query("begin")
    const { rows } = await client.query<LockedSettlement>(
      `select st.lot_id, st.buyer_id, st.vendor_id, st.status, st.due_at, 'Lot ' || l.lot_number || ', ' || h.name as label
         from settlements st join lots l on l.id = st.lot_id join horses h on h.id = l.horse_id
        where st.lot_id = $1 for update of st`,
      [lotId],
    )
    if (!rows.length) throw new SettlementError("That sale wasn't found.")
    const result = await work(client, rows[0])
    await client.query("commit")
    return result
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

export async function buyerReportsPaid(pool: Pool, userId: string, lotId: string) {
  await withSettlement(pool, lotId, async (c, s) => {
    if (s.buyer_id !== userId) throw new SettlementError("Only the buyer can do that.")
    if (s.status !== "awaiting_payment") throw new SettlementError("This sale isn't waiting for payment.")
    await c.query(`update settlements set status = 'buyer_reported_paid', buyer_reported_at = now() where lot_id = $1`, [lotId])
    await audit(c, { actorId: userId, action: "settlement.buyer_reported_paid", targetType: "lot", targetId: lotId })
    await notify(c, {
      userId: s.vendor_id,
      kind: "settlement_buyer_paid",
      title: `Buyer says they've paid: ${s.label}`,
      body: `The buyer of ${s.label} says they've paid. Check that the money is in your account, then confirm it under Sales. Don't approve the HarnessWeb transfer until it has arrived.`,
      link: "/account/sales",
      lotId,
      dedupeKey: `settlement_buyer_paid:${lotId}`,
    })
  })
}

export async function vendorConfirmsPaid(pool: Pool, userId: string, lotId: string) {
  await withSettlement(pool, lotId, async (c, s) => {
    if (s.vendor_id !== userId) throw new SettlementError("Only the vendor can do that.")
    if (s.status !== "awaiting_payment" && s.status !== "buyer_reported_paid") throw new SettlementError("This sale isn't waiting for payment.")
    await c.query(`update settlements set status = 'paid', vendor_confirmed_at = now() where lot_id = $1`, [lotId])
    await audit(c, { actorId: userId, action: "settlement.vendor_confirmed_paid", targetType: "lot", targetId: lotId })
    await notify(c, {
      userId: s.buyer_id,
      kind: "settlement_paid",
      title: `Payment confirmed: ${s.label}`,
      body: `The vendor has confirmed your payment for ${s.label}. Start the ownership transfer in HarnessWeb now; the vendor will approve it.`,
      link: "/account/purchases",
      lotId,
      dedupeKey: `settlement_paid:${lotId}`,
    })
  })
}

export async function vendorReportsDefault(pool: Pool, userId: string, lotId: string, note: string) {
  const trimmed = note.trim()
  if (trimmed.length < 5) throw new SettlementError("Add a short note about what happened.")
  await withSettlement(pool, lotId, async (c, s) => {
    if (s.vendor_id !== userId) throw new SettlementError("Only the vendor can do that.")
    if (s.status !== "awaiting_payment" && s.status !== "buyer_reported_paid") throw new SettlementError("This sale isn't waiting for payment.")
    const { rows: now } = await c.query<{ overdue: boolean }>(`select now() > $1::timestamptz as overdue`, [s.due_at])
    if (!now[0].overdue) throw new SettlementError(`You can report non-payment after the due time, ${dueLabel(s.due_at)}.`)
    await c.query(`update settlements set status = 'defaulted', defaulted_at = now(), default_note = $2 where lot_id = $1`, [lotId, trimmed])
    await c.query(`insert into bidder_suspensions (user_id, reason, lot_id) values ($1, 'non_payment', $2)`, [s.buyer_id, lotId])
    // Bidding stops on every sale at once: the engine only accepts bids from approved registrations.
    await c.query(`update sale_registrations set status = 'suspended', review_note = 'Suspended for non-payment' where user_id = $1 and status in ('approved', 'pending')`, [s.buyer_id])
    await audit(c, { actorId: userId, action: "settlement.vendor_reported_default", targetType: "lot", targetId: lotId, detail: { buyerId: s.buyer_id, note: trimmed } })
    await notify(c, {
      userId: s.buyer_id,
      kind: "settlement_defaulted",
      title: `Bidding suspended: ${s.label}`,
      body: `The vendor of ${s.label} has reported that you haven't paid. Your bidding is suspended on all HarnessBid sales. If you have paid, reply to support with your payment receipt.`,
      link: "/account/purchases",
      lotId,
      dedupeKey: `settlement_defaulted:${lotId}`,
    })
    const { rows: admins } = await c.query<{ id: string }>(`select id from "user" where role = 'admin'`)
    for (const a of admins) {
      await notify(c, {
        userId: a.id,
        kind: "settlement_defaulted_admin",
        title: `Non-payment reported: ${s.label}`,
        body: `The vendor reported non-payment. The buyer's bidding has been suspended. Review it under Admin > Settlements.`,
        link: "/admin/settlements",
        lotId,
        dedupeKey: `settlement_defaulted_admin:${lotId}:${a.id}`,
      })
    }
  })
}

export async function activeSuspension(db: Db, userId: string): Promise<{ reason: string; createdAt: Date } | null> {
  const { rows } = await db.query<{ reason: string; created_at: Date }>(
    `select reason, created_at from bidder_suspensions where user_id = $1 and lifted_at is null order by id desc limit 1`,
    [userId],
  )
  return rows[0] ? { reason: rows[0].reason, createdAt: rows[0].created_at } : null
}

export async function liftSuspension(pool: Pool, adminId: string, userId: string) {
  const { rowCount } = await pool.query(`update bidder_suspensions set lifted_at = now(), lifted_by = $2 where user_id = $1 and lifted_at is null`, [userId, adminId])
  if (rowCount) {
    await audit(pool, { actorId: adminId, action: "bidder.suspension_lifted", targetType: "user", targetId: userId })
    await notify(pool, {
      userId,
      kind: "suspension_lifted",
      title: "You can register to bid again",
      body: "HarnessBid has lifted the suspension on your bidding. Register again for any sale you'd like to bid in.",
      link: "/sale-events",
    })
  }
}

export async function setFeeStatus(pool: Pool, adminId: string, lotId: string, status: "charged" | "waived" | "due") {
  await pool.query(`update settlements set fee_status = $2 where lot_id = $1`, [lotId, status])
  await audit(pool, { actorId: adminId, action: `settlement.fee_${status}`, targetType: "lot", targetId: lotId })
}

// ---------------------------------------------------------------------------
// Reads

export interface SettlementView {
  lotId: string
  lotNumber: number
  horseName: string
  saleName: string
  priceCents: number
  closedAt: string
  dueAt: string
  overdue: boolean
  status: "awaiting_payment" | "buyer_reported_paid" | "paid" | "defaulted" | "cancelled"
  successFeeCents: number
  feeStatus: string
  buyer: { id: string; name: string; email: string; paddle: number | null; suspended: boolean }
  vendor: { name: string; email: string }
}

const VIEW_SQL = `
  select st.lot_id, l.lot_number, h.name as horse_name, se.name as sale_name, st.price_cents, st.closed_at, st.due_at,
         (st.due_at < now()) as overdue, st.status, st.success_fee_cents, st.fee_status,
         b.id as buyer_id, b.name as buyer_name, b.email as buyer_email, r.paddle_number,
         exists (select 1 from bidder_suspensions bs where bs.user_id = st.buyer_id and bs.lifted_at is null) as buyer_suspended,
         coalesce(sa.display_name, v.name) as vendor_name, v.email as vendor_email
    from settlements st
    join lots l on l.id = st.lot_id
    join horses h on h.id = l.horse_id
    join sale_events se on se.id = st.sale_event_id
    join "user" b on b.id = st.buyer_id
    join "user" v on v.id = st.vendor_id
    left join seller_accounts sa on sa.owner_user_id = st.vendor_id
    left join sale_registrations r on r.sale_event_id = st.sale_event_id and r.user_id = st.buyer_id`

function toView(r: Record<string, unknown>): SettlementView {
  return {
    lotId: String(r.lot_id),
    lotNumber: Number(r.lot_number),
    horseName: String(r.horse_name),
    saleName: String(r.sale_name),
    priceCents: Number(r.price_cents),
    closedAt: (r.closed_at as Date).toISOString(),
    dueAt: (r.due_at as Date).toISOString(),
    overdue: Boolean(r.overdue),
    status: r.status as SettlementView["status"],
    successFeeCents: Number(r.success_fee_cents),
    feeStatus: String(r.fee_status),
    buyer: {
      id: String(r.buyer_id),
      name: String(r.buyer_name),
      email: String(r.buyer_email),
      paddle: r.paddle_number === null ? null : Number(r.paddle_number),
      suspended: Boolean(r.buyer_suspended),
    },
    vendor: { name: String(r.vendor_name), email: String(r.vendor_email) },
  }
}

export async function purchasesFor(pool: Pool, userId: string): Promise<SettlementView[]> {
  const { rows } = await pool.query(`${VIEW_SQL} where st.buyer_id = $1 order by st.closed_at desc`, [userId])
  return rows.map(toView)
}

export async function salesFor(pool: Pool, userId: string): Promise<SettlementView[]> {
  const { rows } = await pool.query(`${VIEW_SQL} where st.vendor_id = $1 order by st.closed_at desc`, [userId])
  return rows.map(toView)
}

export async function allSettlements(pool: Pool): Promise<SettlementView[]> {
  const { rows } = await pool.query(
    `${VIEW_SQL} order by (st.status in ('awaiting_payment', 'buyer_reported_paid', 'defaulted')) desc, st.due_at asc limit 200`,
  )
  return rows.map(toView)
}

export function dueLabel(due: Date | string): string {
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Sydney",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(due))
}

// ---------------------------------------------------------------------------
// Vendor payment details

export interface PaymentDetails {
  accountName: string
  bsb: string
  accountNumber: string
  payid: string | null
}

export interface PaymentDetailsState {
  current: PaymentDetails | null
  pending: PaymentDetails | null
  pendingEffectiveAt: string | null
}

export function validatePaymentDetails(input: { accountName: string; bsb: string; accountNumber: string; payid?: string | null }): PaymentDetails {
  const accountName = input.accountName.trim().replace(/\s+/g, " ")
  const bsb = input.bsb.replace(/[\s-]/g, "")
  const accountNumber = input.accountNumber.replace(/\s/g, "")
  const payid = input.payid?.trim() || null
  if (accountName.length < 2 || accountName.length > 80) throw new SettlementError("Enter the account name as your bank shows it.")
  if (!/^\d{6}$/.test(bsb)) throw new SettlementError("A BSB is 6 digits.")
  if (!/^\d{5,10}$/.test(accountNumber)) throw new SettlementError("An account number is 5 to 10 digits.")
  if (payid && payid.length > 120) throw new SettlementError("That PayID is too long.")
  return { accountName, bsb, accountNumber, payid }
}

function fromRow(r: { account_name: string; bsb: string; account_number: string; payid: string | null }): PaymentDetails {
  return { accountName: r.account_name, bsb: r.bsb, accountNumber: r.account_number, payid: r.payid }
}

export async function paymentDetailsState(db: Db, userId: string): Promise<PaymentDetailsState> {
  const { rows } = await db.query(`select * from vendor_payment_details where user_id = $1`, [userId])
  const r = rows[0]
  if (!r) return { current: null, pending: null, pendingEffectiveAt: null }
  return {
    current: fromRow(r),
    pending: r.pending ? (r.pending as PaymentDetails) : null,
    pendingEffectiveAt: r.pending_effective_at ? (r.pending_effective_at as Date).toISOString() : null,
  }
}

/**
 * Saves a vendor's payment details. The first set applies at once (nobody can be
 * paying yet); a change to existing details waits 48 hours and the vendor is told.
 */
export async function savePaymentDetails(pool: Pool, userId: string, input: Parameters<typeof validatePaymentDetails>[0]): Promise<{ immediate: boolean; effectiveAt: string }> {
  const details = validatePaymentDetails(input)
  const client = await pool.connect()
  try {
    await client.query("begin")
    const { rows } = await client.query(`select user_id from vendor_payment_details where user_id = $1 for update`, [userId])
    let result: { immediate: boolean; effectiveAt: string }
    if (!rows.length) {
      await client.query(
        `insert into vendor_payment_details (user_id, account_name, bsb, account_number, payid) values ($1, $2, $3, $4, $5)`,
        [userId, details.accountName, details.bsb, details.accountNumber, details.payid],
      )
      result = { immediate: true, effectiveAt: new Date().toISOString() }
    } else {
      const { rows: up } = await client.query<{ pending_effective_at: Date }>(
        `update vendor_payment_details set pending = $2, pending_effective_at = now() + make_interval(secs => $3), updated_at = now()
          where user_id = $1 returning pending_effective_at`,
        [userId, details, PAYMENT_DETAILS_HOLD_MS / 1000],
      )
      result = { immediate: false, effectiveAt: up[0].pending_effective_at.toISOString() }
      await notify(client, {
        userId,
        kind: "payment_details_changed",
        title: "Your payment details were changed",
        body: `Someone changed the bank details buyers use to pay you. The new details take effect ${dueLabel(up[0].pending_effective_at)}; until then buyers still see your old details. If this wasn't you, cancel the change under Payment details and contact support straight away.`,
        link: "/account/payment-details",
      })
    }
    await audit(client, { actorId: userId, action: result.immediate ? "payment_details.set" : "payment_details.change_requested", targetType: "user", targetId: userId })
    await client.query("commit")
    return result
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

export async function cancelPendingPaymentDetails(pool: Pool, userId: string) {
  const { rowCount } = await pool.query(
    `update vendor_payment_details set pending = null, pending_effective_at = null, updated_at = now() where user_id = $1 and pending is not null`,
    [userId],
  )
  if (rowCount) await audit(pool, { actorId: userId, action: "payment_details.change_cancelled", targetType: "user", targetId: userId })
}

/** Applies changes whose 48-hour hold has passed. */
export async function applyDuePaymentDetails(db: Db): Promise<number> {
  const { rowCount } = await db.query(
    `update vendor_payment_details
        set account_name = pending->>'accountName', bsb = pending->>'bsb', account_number = pending->>'accountNumber',
            payid = nullif(pending->>'payid', ''), pending = null, pending_effective_at = null,
            details_changed_at = now(), updated_at = now()
      where pending is not null and pending_effective_at <= now()`,
  )
  return rowCount ?? 0
}

/**
 * What the winning buyer sees: the vendor's current details, plus whether they changed
 * recently (a warning sign worth a phone call before paying).
 */
export async function vendorDetailsForBuyer(pool: Pool, buyerId: string, lotId: string): Promise<(PaymentDetails & { changedRecently: boolean }) | null> {
  const { rows } = await pool.query(
    `select d.account_name, d.bsb, d.account_number, d.payid, coalesce(d.details_changed_at > now() - interval '14 days', false) as recent
       from settlements st join vendor_payment_details d on d.user_id = st.vendor_id
      where st.lot_id = $1 and st.buyer_id = $2 and st.status in ('awaiting_payment', 'buyer_reported_paid')`,
    [lotId, buyerId],
  )
  if (!rows[0]) return null
  await audit(pool, { actorId: buyerId, action: "payment_details.viewed", targetType: "lot", targetId: lotId })
  return { ...fromRow(rows[0]), changedRecently: Boolean(rows[0].recent) }
}

export function maskAccount(n: string): string {
  return n.length <= 3 ? n : `${"•".repeat(n.length - 3)}${n.slice(-3)}`
}

export function formatBsb(bsb: string): string {
  return `${bsb.slice(0, 3)}-${bsb.slice(3)}`
}
