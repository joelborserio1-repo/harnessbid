/**
 * Shared setup for Postgres integration tests. Point HARNESSBID_TEST_DATABASE_URL at a
 * DISPOSABLE database: resetDatabase drops and rebuilds its public schema from db/migrations.
 */
import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import { runMigrations } from "../../db/migrate"

export const TEST_DATABASE_URL = process.env.HARNESSBID_TEST_DATABASE_URL

export async function resetDatabase(pool: Pool): Promise<void> {
  await pool.query(`drop schema if exists public cascade; create schema public;`)
  await runMigrations(pool)
}

/** @deprecated name kept for older tests */
export const resetEngineSchema = resetDatabase

export async function dbNow(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ now_ms: string }>(`select (extract(epoch from clock_timestamp())*1000)::bigint as now_ms`)
  return Number(rows[0].now_ms)
}

export async function createUser(
  pool: Pool,
  opts: { role?: "member" | "admin"; twoFactorEnabled?: boolean; name?: string } = {},
): Promise<string> {
  const id = randomUUID()
  await pool.query(
    `insert into "user" (id, name, email, "emailVerified", role, "twoFactorEnabled") values ($1, $2, $3, true, $4, $5)`,
    [id, opts.name ?? "Test User", `${id}@example.test`, opts.role ?? "member", opts.twoFactorEnabled ?? true],
  )
  return id
}

export interface SaleFixture {
  saleId: string
  vendorId: string
  sellerId: string
}

/** A vendor with a seller account and an empty draft sale. */
export async function createSaleFixture(pool: Pool): Promise<SaleFixture> {
  const vendorId = await createUser(pool, { name: "Vendor" })
  const sellerId = randomUUID()
  await pool.query(`insert into seller_accounts (id, owner_user_id, slug, display_name) values ($1, $2, $3, 'Test Stud')`, [
    sellerId,
    vendorId,
    `stud-${sellerId.slice(0, 8)}`,
  ])
  const saleId = randomUUID()
  await pool.query(`insert into sale_events (id, slug, name) values ($1, $2, 'Test Sale')`, [saleId, `sale-${saleId.slice(0, 8)}`])
  return { saleId, vendorId, sellerId }
}

let lotCounter = 0
/** A published horse and a catalogue lot in the fixture's sale; returns the lot id. */
export async function createLotRow(pool: Pool, f: SaleFixture, startCents = 1000_00, reserveCents: number | null = null) {
  const horseId = randomUUID()
  await pool.query(
    `insert into horses (id, seller_account_id, slug, name, sex, status, published_at) values ($1, $2, $3, 'Test Horse', 'gelding', 'published', now())`,
    [horseId, f.sellerId, `horse-${horseId.slice(0, 8)}`],
  )
  const lotId = randomUUID()
  await pool.query(
    `insert into lots (id, sale_event_id, horse_id, lot_number, start_cents, reserve_cents, status) values ($1, $2, $3, $4, $5, $6, 'scheduled')`,
    [lotId, f.saleId, horseId, ++lotCounter, startCents, reserveCents],
  )
  return lotId
}

export async function registerBidder(
  pool: Pool,
  saleId: string,
  opts: { limitCents?: number; status?: string; connectedVendorIds?: string[] } = {},
): Promise<string> {
  const userId = await createUser(pool)
  await pool.query(
    `insert into sale_registrations (sale_event_id, user_id, status, limit_cents, connected_vendor_ids) values ($1, $2, $3, $4, $5)`,
    [saleId, userId, opts.status ?? "approved", opts.limitCents ?? 10_000_000_00, opts.connectedVendorIds ?? []],
  )
  return userId
}
