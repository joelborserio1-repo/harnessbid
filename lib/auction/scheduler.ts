/**
 * Opens lots whose opening time has passed and closes lots whose (possibly
 * extended) close time has passed. Each lot is re-checked under its row lock by
 * the engine, so running this on several workers, or late, is safe.
 */
import type { Pool } from "pg"
import { runLotCommand } from "./store"

export interface SchedulerResult {
  opened: string[]
  closed: string[]
}

/**
 * `open: false` holds lots that are due to open (used while a platform incident is open);
 * closing always runs, because a paused lot is never closed.
 */
export async function runScheduler(pool: Pool, limit = 100, opts: { open?: boolean } = {}): Promise<SchedulerResult> {
  const allowOpen = opts.open ?? true
  const { rows } = await pool.query<{ lot_id: string; action: "open" | "close" }>(
    `with clock as (select (extract(epoch from clock_timestamp()) * 1000)::bigint as now_ms)
     select lot_id::text,
            case when state->>'status' = 'scheduled' then 'open' else 'close' end as action
       from public.engine_lots, clock
      where ($2::boolean and state->>'status' = 'scheduled' and (state->>'opensAt')::bigint <= clock.now_ms)
         or (state->>'status' = 'open' and (state->>'closesAt')::bigint <= clock.now_ms)
      order by (state->>'closesAt')::bigint
      limit $1`,
    [limit, allowOpen],
  )
  const result: SchedulerResult = { opened: [], closed: [] }
  for (const row of rows) {
    const outcome = await runLotCommand(pool, row.lot_id, { type: row.action })
    // A rejection here means someone else got there first, or a late bid extended the lot.
    if (outcome.ok) (row.action === "open" ? result.opened : result.closed).push(row.lot_id)
  }
  return result
}
