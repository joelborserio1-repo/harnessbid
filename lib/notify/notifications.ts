/**
 * In-app notifications, with an email copy when the user's preferences allow.
 * SMS and push are recorded as preferences only until providers are chosen (Phase 1).
 */
import type { Pool, PoolClient } from "pg"
import { queueEmail } from "./email"

export interface NotificationInput {
  userId: string
  kind: string
  title: string
  body: string
  link?: string | null
  lotId?: string | null
  /** Makes the notification idempotent: a second insert with the same key is ignored. */
  dedupeKey?: string | null
  email?: boolean
}

const APP_URL = () => `${process.env.BETTER_AUTH_URL ?? "http://localhost:3000"}${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}`

/** Returns true if a new notification was created. */
export async function notify(db: Pool | PoolClient, n: NotificationInput): Promise<boolean> {
  const { rows } = await db.query<{ id: string; email: string; wants_email: boolean }>(
    `with ins as (
       insert into notifications (user_id, kind, title, body, link, lot_id, dedupe_key)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (dedupe_key) do nothing
       returning id, user_id
     )
     select ins.id, u.email, coalesce(p.email, true) as wants_email
       from ins join "user" u on u.id = ins.user_id
       left join notification_preferences p on p.user_id = ins.user_id`,
    [n.userId, n.kind, n.title, n.body, n.link ?? null, n.lotId ?? null, n.dedupeKey ?? null],
  )
  const created = rows[0]
  if (!created) return false
  if (n.email !== false && created.wants_email) {
    await queueEmail(db, {
      to: created.email,
      subject: n.title,
      text: `${n.body}${n.link ? `\n\n${APP_URL()}${n.link}` : ""}\n\nManage alerts: ${APP_URL()}/account/notifications`,
    })
  }
  return true
}

export async function audit(
  db: Pool | PoolClient,
  e: { actorId: string | null; action: string; targetType: string; targetId: string; detail?: Record<string, unknown> },
) {
  await db.query(`insert into audit_log (actor_id, action, target_type, target_id, detail) values ($1, $2, $3, $4, $5)`, [
    e.actorId,
    e.action,
    e.targetType,
    e.targetId,
    e.detail ?? {},
  ])
}
