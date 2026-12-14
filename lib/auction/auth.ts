import { createClient } from "@supabase/supabase-js"

/** Returns the authenticated user's id, or null. */
export type Authenticate = (request: Request) => Promise<string | null>

/**
 * Verifies a Supabase access token sent as `Authorization: Bearer <token>`.
 * The token is checked by Supabase Auth on every bid, so a revoked session cannot bid.
 */
export const authenticateWithSupabase: Authenticate = async (request) => {
  const header = request.headers.get("authorization") ?? ""
  const match = /^Bearer\s+(.+)$/i.exec(header)
  if (!match) return null
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !anonKey) throw new Error("Supabase environment is not configured")
  const supabase = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data, error } = await supabase.auth.getUser(match[1])
  if (error || !data.user) return null
  return data.user.id
}
