/** Liveness: the process is up and serving requests. No database call. */
export const dynamic = "force-dynamic"

export function GET() {
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } })
}
