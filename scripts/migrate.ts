/** Applies pending SQL migrations from db/migrations to DATABASE_URL. */
import { getPool } from "../lib/db/pool"
import { runMigrations } from "../lib/db/migrate"

async function main() {
  const pool = getPool()
  const ran = await runMigrations(pool, undefined, (m) => console.log(m))
  console.log(ran.length ? `${ran.length} migration(s) applied` : "Database is up to date")
  await pool.end()
}

main().catch((e) => {
  console.error(e.message)
  process.exit(1)
})
