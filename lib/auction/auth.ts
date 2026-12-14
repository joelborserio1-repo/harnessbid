import { sessionFromHeaders } from "@/lib/auth/server"

/** Who is making an engine API request. */
export interface Viewer {
  userId: string
  /** Authenticator-app MFA is set up (required before the first bid, ACC-1). */
  mfaEnabled: boolean
  /** Sign-in time, used for step-up checks on large bids (ACC-3). */
  signedInAt: number
}

export type Authenticate = (request: Request) => Promise<Viewer | null>

/** Reads the HarnessBid session cookie. Sessions are checked against Postgres on every call. */
export const authenticateWithSession: Authenticate = async (request) => {
  const user = await sessionFromHeaders(request.headers)
  if (!user) return null
  return { userId: user.id, mfaEnabled: user.twoFactorEnabled, signedInAt: user.signedInAt }
}
