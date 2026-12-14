/** Shared setup for Postgres integration tests (see store.integration.test.ts for usage). */
import { readFileSync } from "node:fs"
import type { Pool } from "pg"

export const TEST_DATABASE_URL = process.env.HARNESSBID_TEST_DATABASE_URL

const MIGRATION = new URL("../../../supabase/migrations/202612140001_auction_engine.sql", import.meta.url)

export function engineCoreSql(): string {
  const sql = readFileSync(MIGRATION, "utf8")
  const start = sql.indexOf("-- BEGIN ENGINE CORE")
  const end = sql.indexOf("-- END ENGINE CORE")
  if (start < 0 || end < 0) throw new Error("Engine core markers missing from migration")
  return sql.slice(start, end)
}

/** Drops and recreates the engine tables. Only ever point this at a disposable database. */
export async function resetEngineSchema(pool: Pool): Promise<void> {
  await pool.query(
    `drop table if exists public.engine_outbox, public.bid_commands, public.lot_events, public.engine_lots, public.sale_registrations cascade`,
  )
  await pool.query(engineCoreSql())
}

export async function dbNow(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ now_ms: string }>(`select (extract(epoch from clock_timestamp())*1000)::bigint as now_ms`)
  return Number(rows[0].now_ms)
}
