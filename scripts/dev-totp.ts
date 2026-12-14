/**
 * DEVELOPMENT ONLY: prints the current authenticator code for a local account, so seeded
 * test accounts can sign in without a phone.   npm run dev:totp -- admin@example.test
 */
import { createOTP } from "@better-auth/utils/otp"
import { symmetricDecrypt } from "better-auth/crypto"
import { getPool } from "../lib/db/pool"

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("dev:totp is disabled in production")
  const url = process.env.DATABASE_URL ?? ""
  if (!/localhost|127\.0\.0\.1|^postgres:\/\/\/|^postgresql:\/\/\//.test(url)) throw new Error("dev:totp only runs against a local database")
  const email = process.argv[2]
  if (!email) throw new Error("Usage: npm run dev:totp -- <email>")
  const pool = getPool()
  const { rows } = await pool.query<{ secret: string }>(
    `select t.secret from "twoFactor" t join "user" u on u.id = t."userId" where lower(u.email) = lower($1)`,
    [email],
  )
  if (!rows[0]) throw new Error(`${email} has no authenticator set up`)
  const secret = await symmetricDecrypt({ key: process.env.BETTER_AUTH_SECRET!, data: rows[0].secret })
  console.log(await createOTP(secret, { digits: 6, period: 30 }).totp())
  await pool.end()
}

main().catch((e) => {
  console.error(e.message)
  process.exit(1)
})
