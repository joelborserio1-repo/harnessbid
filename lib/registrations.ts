/**
 * Bidder registration per sale (ACC-2), connected-party declarations (ACC-4) and the admin
 * approval queue (ADM-1). Identity checks (KYC) and card holds wait on the Phase 1 provider
 * choice; kyc_status is recorded so the approval queue can show it once wired.
 */
import type { Pool } from "pg"
import { audit, notify } from "@/lib/notify/notifications"

export class RegistrationError extends Error {}

export interface SaleVendor {
  userId: string
  name: string
}

/** Vendors with lots in the sale: the people a bidder may be connected to. */
export async function saleVendors(pool: Pool, saleId: string): Promise<SaleVendor[]> {
  const { rows } = await pool.query<SaleVendor>(
    `select distinct s.owner_user_id as "userId", s.display_name as name
       from lots l join horses h on h.id = l.horse_id join seller_accounts s on s.id = h.seller_account_id
      where l.sale_event_id = $1 and l.status <> 'withdrawn'
      order by s.display_name`,
    [saleId],
  )
  return rows
}

export interface RegistrationRequest {
  saleId: string
  userId: string
  requestedLimitCents: number
  connectedVendorIds: string[]
  connectionNotes?: string | null
  acceptConditions: boolean
}

export async function requestRegistration(pool: Pool, r: RegistrationRequest): Promise<{ id: string; status: string }> {
  if (!r.acceptConditions) throw new RegistrationError("You need to accept the conditions of sale")
  if (!Number.isInteger(r.requestedLimitCents) || r.requestedLimitCents < 1_000_00) {
    throw new RegistrationError("Request a bidding limit of at least A$1,000")
  }
  const suspended = await pool.query(`select 1 from bidder_suspensions where user_id = $1 and lifted_at is null limit 1`, [r.userId])
  if (suspended.rowCount) throw new RegistrationError("Your bidding is suspended because a sale wasn't paid for. Contact HarnessBid support.")
  const sale = await pool.query<{ status: string }>(`select status from sale_events where id = $1`, [r.saleId])
  if (!sale.rows[0]) throw new RegistrationError("Sale not found")
  if (!["scheduled", "live"].includes(sale.rows[0].status)) throw new RegistrationError("Registration for this sale is closed")

  const vendors = new Set((await saleVendors(pool, r.saleId)).map((v) => v.userId))
  const connected = [...new Set(r.connectedVendorIds)].filter((id) => vendors.has(id))

  const existing = await pool.query<{ id: string; status: string }>(
    `select id, status from sale_registrations where sale_event_id = $1 and user_id = $2`,
    [r.saleId, r.userId],
  )
  const prev = existing.rows[0]
  if (prev?.status === "approved") throw new RegistrationError("You're already approved to bid in this sale")
  if (prev?.status === "suspended") throw new RegistrationError("Your registration is suspended; contact HarnessBid")

  const { rows } = await pool.query<{ id: string; status: string }>(
    `insert into sale_registrations (sale_event_id, user_id, status, requested_limit_cents, connected_vendor_ids, connection_notes, accepted_conditions_at)
     values ($1, $2, 'pending', $3, $4, $5, now())
     on conflict (sale_event_id, user_id) do update
       set status = 'pending', requested_limit_cents = excluded.requested_limit_cents,
           connected_vendor_ids = excluded.connected_vendor_ids, connection_notes = excluded.connection_notes,
           accepted_conditions_at = now(), reviewed_by = null, reviewed_at = null, review_note = null
     returning id, status`,
    [r.saleId, r.userId, r.requestedLimitCents, connected, r.connectionNotes?.trim() || null],
  )
  await audit(pool, {
    actorId: r.userId,
    action: "registration.request",
    targetType: "sale_registration",
    targetId: rows[0].id,
    detail: { requestedLimitCents: r.requestedLimitCents, connectedVendorIds: connected },
  })
  return rows[0]
}

export interface PendingRegistration {
  id: string
  saleId: string
  saleName: string
  userId: string
  name: string
  email: string
  emailVerified: boolean
  mfa: boolean
  requestedLimitCents: number
  connectedVendors: string[]
  connectionNotes: string | null
  kycStatus: string
  priorApprovals: number
  createdAt: string
}

export async function pendingRegistrations(pool: Pool): Promise<PendingRegistration[]> {
  const { rows } = await pool.query<PendingRegistration>(
    `select r.id, r.sale_event_id as "saleId", se.name as "saleName", u.id as "userId", u.name, u.email,
            u."emailVerified" as "emailVerified", coalesce(u."twoFactorEnabled", false) as mfa,
            r.requested_limit_cents::float8 as "requestedLimitCents",
            coalesce((select array_agg(s.display_name order by s.display_name) from seller_accounts s
                       where s.owner_user_id = any(r.connected_vendor_ids)), '{}') as "connectedVendors",
            r.connection_notes as "connectionNotes", r.kyc_status as "kycStatus",
            (select count(*) from sale_registrations p where p.user_id = r.user_id and p.status = 'approved')::int as "priorApprovals",
            r.created_at::text as "createdAt"
       from sale_registrations r
       join sale_events se on se.id = r.sale_event_id
       join "user" u on u.id = r.user_id
      where r.status = 'pending'
      order by r.created_at`,
  )
  return rows
}

export async function approveRegistration(
  pool: Pool,
  a: { registrationId: string; adminId: string; limitCents: number; note?: string | null },
): Promise<{ paddleNumber: number }> {
  if (!Number.isInteger(a.limitCents) || a.limitCents < 1_000_00 || a.limitCents % 100 !== 0) {
    throw new RegistrationError("Set a limit of at least A$1,000 in whole dollars")
  }
  const client = await pool.connect()
  try {
    await client.query("begin")
    const { rows } = await client.query<{ user_id: string; sale_event_id: string; status: string; sale_name: string; sale_slug: string; paddle_number: number | null }>(
      `select r.user_id, r.sale_event_id, r.status, r.paddle_number, se.name as sale_name, se.slug as sale_slug
         from sale_registrations r join sale_events se on se.id = r.sale_event_id
        where r.id = $1 for update of r`,
      [a.registrationId],
    )
    const r = rows[0]
    if (!r) throw new RegistrationError("Registration not found")
    if (r.user_id === a.adminId) throw new RegistrationError("You can't approve your own registration")
    if (!["pending", "suspended"].includes(r.status)) throw new RegistrationError(`Registration is already ${r.status}`)
    // Serialise paddle numbers per sale.
    await client.query(`select pg_advisory_xact_lock(hashtext('paddle:' || $1))`, [r.sale_event_id])
    const paddle =
      r.paddle_number ??
      Number(
        (
          await client.query<{ n: number }>(
            `select coalesce(max(paddle_number), 99) + 1 as n from sale_registrations where sale_event_id = $1`,
            [r.sale_event_id],
          )
        ).rows[0].n,
      )
    await client.query(
      `update sale_registrations set status = 'approved', limit_cents = $2, paddle_number = $3,
              reviewed_by = $4, reviewed_at = now(), review_note = $5 where id = $1`,
      [a.registrationId, a.limitCents, paddle, a.adminId, a.note?.trim() || null],
    )
    await audit(client, {
      actorId: a.adminId,
      action: "registration.approve",
      targetType: "sale_registration",
      targetId: a.registrationId,
      detail: { limitCents: a.limitCents, paddle },
    })
    await notify(client, {
      userId: r.user_id,
      kind: "registration_approved",
      title: `You're approved to bid in ${r.sale_name}`,
      body: `Your bidder number is ${paddle} and your limit is A$${(a.limitCents / 100).toLocaleString("en-AU")}.`,
      link: `/sale-events/${r.sale_slug}`,
      dedupeKey: `registration_approved:${a.registrationId}:${paddle}`,
    })
    await client.query("commit")
    return { paddleNumber: paddle }
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

export async function rejectRegistration(pool: Pool, a: { registrationId: string; adminId: string; note: string }) {
  if (!a.note.trim()) throw new RegistrationError("Give the bidder a reason")
  const client = await pool.connect()
  try {
    await client.query("begin")
    const { rows } = await client.query<{ user_id: string; sale_name: string }>(
      `update sale_registrations r set status = 'rejected', limit_cents = 0, reviewed_by = $2, reviewed_at = now(), review_note = $3
         from sale_events se
        where r.id = $1 and se.id = r.sale_event_id and r.status = 'pending' and r.user_id <> $2
        returning r.user_id, se.name as sale_name`,
      [a.registrationId, a.adminId, a.note.trim()],
    )
    if (!rows[0]) throw new RegistrationError("Registration not found, not pending, or your own")
    await audit(client, { actorId: a.adminId, action: "registration.reject", targetType: "sale_registration", targetId: a.registrationId, detail: { note: a.note } })
    await notify(client, {
      userId: rows[0].user_id,
      kind: "registration_rejected",
      title: `Your registration for ${rows[0].sale_name} wasn't approved`,
      body: `Reason: ${a.note.trim()}. Reply to this email or contact HarnessBid if you think this is wrong.`,
      link: "/account",
    })
    await client.query("commit")
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

export interface MyRegistration {
  saleId: string
  saleSlug: string
  saleName: string
  status: string
  limitCents: number
  paddleNumber: number | null
  reviewNote: string | null
}

export async function myRegistrations(pool: Pool, userId: string): Promise<MyRegistration[]> {
  const { rows } = await pool.query<MyRegistration>(
    `select se.id as "saleId", se.slug as "saleSlug", se.name as "saleName", r.status, r.limit_cents::float8 as "limitCents",
            r.paddle_number as "paddleNumber", r.review_note as "reviewNote"
       from sale_registrations r join sale_events se on se.id = r.sale_event_id
      where r.user_id = $1 order by se.opens_at desc nulls last`,
    [userId],
  )
  return rows
}
