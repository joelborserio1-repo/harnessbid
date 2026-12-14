/**
 * Better Auth configuration, shared by the running app and the schema generator.
 * Accounts live in our own Postgres (tables: user, session, account, verification, twoFactor).
 */
import type { BetterAuthOptions } from "better-auth"
import { twoFactor } from "better-auth/plugins/two-factor"
import type { Pool } from "pg"
import { queueEmail } from "@/lib/notify/email"

export const AUTH_BASE_PATH = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/auth`

export function authOptions(pool: Pool) {
  return {
    appName: "HarnessBid",
    database: pool,
    baseURL: process.env.BETTER_AUTH_URL,
    secret: process.env.BETTER_AUTH_SECRET,
    basePath: AUTH_BASE_PATH,
    trustedOrigins: process.env.BETTER_AUTH_URL ? [process.env.BETTER_AUTH_URL] : [],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      sendResetPassword: async ({ user, url }) => {
        await queueEmail(pool, {
          to: user.email,
          subject: "Reset your HarnessBid password",
          text: `Someone asked to reset the password for this HarnessBid account.\n\nReset it here: ${url}\n\nIf this wasn't you, ignore this email.`,
        })
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        await queueEmail(pool, {
          to: user.email,
          subject: "Confirm your HarnessBid email",
          text: `Welcome to HarnessBid.\n\nConfirm your email address: ${url}`,
        })
      },
    },
    user: {
      additionalFields: {
        role: { type: "string", required: false, defaultValue: "member", input: false },
        phone: { type: "string", required: false },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 14,
      updateAge: 60 * 60 * 24,
    },
    rateLimit: { enabled: true, window: 60, max: 30, storage: "database" as const },
    advanced: { database: { generateId: "uuid" as const } },
    plugins: [twoFactor({ issuer: "HarnessBid" })],
  } satisfies BetterAuthOptions
}
