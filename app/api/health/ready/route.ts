/**
 * Readiness: 200 when this server can reach the database, 503 when it can't (a load
 * balancer should stop sending it traffic). Also reports worker heartbeats, the
 * real-time backlog and any open platform incident, for monitoring.
 */
import { getPool } from "@/lib/db/pool"
import { platformStatus } from "@/lib/ops/watchdog"

export const dynamic = "force-dynamic"

const WORKER_STALE_SECONDS = 30

export async function GET() {
  const headers = { "cache-control": "no-store" }
  try {
    const status = await Promise.race([
      platformStatus(getPool()),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 3_000)),
    ])
    const freshest = status.workers[0]?.seenSecondsAgo ?? null
    return Response.json(
      {
        ok: true,
        database: "up",
        worker: freshest !== null && freshest <= WORKER_STALE_SECONDS ? "up" : "stale",
        workerSeenSecondsAgo: freshest,
        relayBacklog: status.relayBacklog,
        relayLagMs: status.relayLagMs,
        incident: status.incident ? { reason: status.incident.reason, since: new Date(status.incident.startedAt).toISOString() } : null,
      },
      { headers },
    )
  } catch {
    return Response.json({ ok: false, database: "down" }, { status: 503, headers })
  }
}
