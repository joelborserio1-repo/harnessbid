/**
 * Server-only Postgres pool for the auction engine.
 * HARNESSBID_DATABASE_URL must be a direct (non-browser) connection string, e.g. the
 * Supabase "session pooler" or direct URL. Never expose it in NEXT_PUBLIC_* vars.
 */
import { Pool } from "pg"

declare global {
  // Survives Next.js dev hot reloads so we don't leak pools.
  var __harnessbidEnginePool: Pool | undefined
}

export function getEnginePool(): Pool {
  if (typeof window !== "undefined") throw new Error("The engine pool is server-only")
  const url = process.env.HARNESSBID_DATABASE_URL
  if (!url) throw new Error("HARNESSBID_DATABASE_URL is not set")
  globalThis.__harnessbidEnginePool ??= new Pool({ connectionString: url, max: 10 })
  return globalThis.__harnessbidEnginePool
}
