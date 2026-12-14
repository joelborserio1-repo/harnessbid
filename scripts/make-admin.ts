/** Promotes an existing account to admin:  npm run user:admin -- someone@example.com */
import { getPool } from "../lib/db/pool"

async function main() {
  const email = process.argv[2]
  if (!email) throw new Error("Usage: npm run user:admin -- <email>")
  const pool = getPool()
  const { rowCount } = await pool.query(`update "user" set role = 'admin' where lower(email) = lower($1)`, [email])
  if (!rowCount) throw new Error(`No account with email ${email}`)
  await pool.query(`insert into audit_log (action, target_type, target_id, detail) values ('user.promote_admin', 'user', $1, '{"via":"cli"}')`, [email])
  console.log(`${email} is now an admin (they must set up two-factor before using admin pages)`)
  await pool.end()
}

main().catch((e) => {
  console.error(e.message)
  process.exit(1)
})
