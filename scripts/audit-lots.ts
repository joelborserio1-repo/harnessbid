/**
 * Audits closed lots' event logs (hash chain, engine decisions, final result).
 *   npm run audit:lots           only lots not yet audited, or whose log has grown
 *   npm run audit:lots -- --all  every closed lot
 * Exits with status 1 if any lot fails.
 */
import { getPool } from "../lib/db/pool"
import { auditLots } from "../lib/ops/audit"

async function main() {
  const pool = getPool()
  const all = process.argv.includes("--all")
  let audited = 0
  const failed: Awaited<ReturnType<typeof auditLots>>["failed"] = []
  for (;;) {
    const r = await auditLots(pool, { all, limit: 500 })
    audited += r.audited
    failed.push(...r.failed)
    // --all re-selects every lot each time, so one pass is enough.
    if (all || r.audited < 500) break
  }
  for (const f of failed) console.error(`FAIL ${f.lotId}: ${f.problems.join("; ")}`)
  console.log(`${audited} lot(s) audited, ${failed.length} failed`)
  await pool.end()
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
