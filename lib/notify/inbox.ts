import type { Pool } from "pg"

export interface InboxItem {
  id: string
  kind: string
  title: string
  body: string
  link: string | null
  createdAt: Date
  read: boolean
}

export interface Preferences {
  email: boolean
  sms: boolean
  push: boolean
}

export async function listNotifications(pool: Pool, userId: string, limit = 50): Promise<InboxItem[]> {
  const { rows } = await pool.query<{ id: string; kind: string; title: string; body: string; link: string | null; created_at: Date; read_at: Date | null }>(
    `select id, kind, title, body, link, created_at, read_at from notifications where user_id = $1 order by id desc limit $2`,
    [userId, limit],
  )
  return rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, link: r.link, createdAt: r.created_at, read: r.read_at !== null }))
}

export async function unreadCount(pool: Pool, userId: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(`select count(*)::int as n from notifications where user_id = $1 and read_at is null`, [userId])
  return rows[0].n
}

/** Marks everything up to and including `upToId` as read (so alerts that arrive meanwhile stay unread). */
export async function markRead(pool: Pool, userId: string, upToId: string): Promise<void> {
  await pool.query(`update notifications set read_at = now() where user_id = $1 and read_at is null and id <= $2`, [userId, upToId])
}

export async function getPreferences(pool: Pool, userId: string): Promise<Preferences> {
  const { rows } = await pool.query<Preferences>(`select email, sms, push from notification_preferences where user_id = $1`, [userId])
  return rows[0] ?? { email: true, sms: false, push: false }
}

export async function setPreferences(pool: Pool, userId: string, p: Pick<Preferences, "email">): Promise<void> {
  await pool.query(
    `insert into notification_preferences (user_id, email) values ($1, $2)
     on conflict (user_id) do update set email = excluded.email, updated_at = now()`,
    [userId, p.email],
  )
}
