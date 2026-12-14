import { sessionFromHeaders } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { unreadCount } from "@/lib/notify/inbox"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/notifications/unread  -> {"count": n} for the header bell. */
export async function GET(request: Request) {
  const user = await sessionFromHeaders(request.headers)
  const count = user ? await unreadCount(getPool(), user.id) : 0
  return Response.json({ count }, { headers: { "cache-control": "no-store" } })
}
