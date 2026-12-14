/**
 * Minimal forward-only migration runner. Applies db/migrations/*.sql in name order,
 * each in its own transaction, and records them in schema_migrations.
 */
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import type { Pool } from "pg"

export const MIGRATIONS_DIR = path.resolve(process.cwd(), "db/migrations")

export async function runMigrations(pool: Pool, dir = MIGRATIONS_DIR, log: (m: string) => void = () => undefined) {
  await pool.query(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`)
  const { rows } = await pool.query<{ name: string }>(`select name from schema_migrations`)
  const applied = new Set(rows.map((r) => r.name))
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()
  const ran: string[] = []
  for (const file of files) {
    if (applied.has(file)) continue
    const sql = readFileSync(path.join(dir, file), "utf8")
    const client = await pool.connect()
    try {
      await client.query("begin")
      await client.query(sql)
      await client.query(`insert into schema_migrations (name) values ($1)`, [file])
      await client.query("commit")
      ran.push(file)
      log(`applied ${file}`)
    } catch (error) {
      await client.query("rollback").catch(() => undefined)
      throw new Error(`Migration ${file} failed: ${(error as Error).message}`)
    } finally {
      client.release()
    }
  }
  return ran
}
