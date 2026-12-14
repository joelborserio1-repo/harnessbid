/** Server-side auth: the Better Auth instance and helpers for pages, actions and APIs. */
import { betterAuth } from "better-auth"
import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { getPool } from "@/lib/db/pool"
import { authOptions } from "./options"

function createAuth() {
  return betterAuth(authOptions(getPool()))
}

declare global {
  var __harnessbidAuth: ReturnType<typeof createAuth> | undefined
}

export function getAuth() {
  globalThis.__harnessbidAuth ??= createAuth()
  return globalThis.__harnessbidAuth
}

export interface CurrentUser {
  id: string
  name: string
  email: string
  emailVerified: boolean
  role: "member" | "admin"
  twoFactorEnabled: boolean
  /** When this session was created (sign-in time, after any two-factor step). */
  signedInAt: number
}

export async function sessionFromHeaders(h: Headers): Promise<CurrentUser | null> {
  const session = await getAuth().api.getSession({ headers: h })
  if (!session) return null
  const u = session.user as typeof session.user & { role?: string | null; twoFactorEnabled?: boolean | null }
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    emailVerified: u.emailVerified,
    role: u.role === "admin" ? "admin" : "member",
    twoFactorEnabled: Boolean(u.twoFactorEnabled),
    signedInAt: new Date(session.session.createdAt).getTime(),
  }
}

export async function currentUser(): Promise<CurrentUser | null> {
  return sessionFromHeaders(await headers())
}

/** For pages and server actions: sends signed-out visitors to the login page. */
export async function requireUser(next = "/account"): Promise<CurrentUser> {
  const user = await currentUser()
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`)
  return user
}

export async function requireAdmin(): Promise<CurrentUser> {
  const user = await requireUser("/admin")
  if (user.role !== "admin") redirect("/account?denied=admin")
  if (!user.twoFactorEnabled) redirect("/account/security?required=admin")
  return user
}
