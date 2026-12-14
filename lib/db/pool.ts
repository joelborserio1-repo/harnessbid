/**
 * The single server-side Postgres pool for HarnessBid (app data, auth and the auction engine).
 * DATABASE_URL is server-only; never expose it in NEXT_PUBLIC_* variables.
 */
import { Pool } from "pg"

declare global {
  // Survives Next.js dev hot reloads so we don't leak pools.
  var __harnessbidPool: Pool | undefined
}

export function getPool(): Pool {
  if (typeof window !== "undefined") throw new Error("The database pool is server-only")
  const url = process.env.DATABASE_URL
  if (!url) throw new Error("DATABASE_URL is not set")
  globalThis.__harnessbidPool ??= new Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_MAX ?? 10) })
  return globalThis.__harnessbidPool
}

export function hasDatabase(): boolean {
  return Boolean(process.env.DATABASE_URL)
}
