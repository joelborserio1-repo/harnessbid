import type { Pool } from "pg"

export class WatchlistError extends Error {}

/** Adds or removes a lot from the user's watchlist. Returns whether they now watch it. */
export async function setWatching(pool: Pool, userId: string, lotId: string, watch: boolean): Promise<boolean> {
  if (watch) {
    const { rowCount } = await pool.query(
      `insert into watchlist (user_id, lot_id)
       select $1, l.id from lots l join sale_events se on se.id = l.sale_event_id
        where l.id = $2 and l.status = 'scheduled' and se.status in ('scheduled', 'live')
       on conflict do nothing`,
      [userId, lotId],
    )
    if (!rowCount) {
      const { rowCount: already } = await pool.query(`select 1 from watchlist where user_id = $1 and lot_id = $2`, [userId, lotId])
      if (!already) throw new WatchlistError("This lot can't be watched; it may be closed or withdrawn")
    }
    return true
  }
  await pool.query(`delete from watchlist where user_id = $1 and lot_id = $2`, [userId, lotId])
  return false
}

export async function watchedLotIds(pool: Pool, userId: string): Promise<string[]> {
  const { rows } = await pool.query<{ lot_id: string }>(`select lot_id from watchlist where user_id = $1 order by created_at desc`, [userId])
  return rows.map((r) => r.lot_id)
}
