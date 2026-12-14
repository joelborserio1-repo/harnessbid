import { Card, CardContent } from "@/components/ui/card"
import { getPool } from "@/lib/db/pool"
import { platformStatus } from "@/lib/ops/watchdog"

export const metadata = { title: "Platform status | HarnessBid admin" }
export const dynamic = "force-dynamic"

const REASON: Record<string, string> = {
  database_unavailable: "Database unavailable",
  database_slow: "Database slow",
  realtime_delayed: "Live updates delayed",
}

const sydney = (d: Date) =>
  new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", dateStyle: "medium", timeStyle: "medium" }).format(d)

export default async function StatusPage() {
  const pool = getPool()
  const [status, recent, audits] = await Promise.all([
    platformStatus(pool),
    pool.query<{ id: string; reason: string; started_at: Date; resolved_at: Date | null; lots_paused: number }>(
      `select id::text, reason, started_at, resolved_at, lots_paused from platform_incidents order by id desc limit 10`,
    ),
    pool.query<{ audited: number; failed: number; last: Date | null }>(
      `select count(*)::int as audited, count(*) filter (where not ok)::int as failed, max(audited_at) as last from lot_audits`,
    ),
  ])
  const audit = audits.rows[0]
  const worker = status.workers[0]
  const workerOk = worker && worker.seenSecondsAgo <= 30

  return (
    <div className="space-y-6">
      <h1 className="font-sora text-2xl font-semibold">Platform status</h1>

      {status.incident ? (
        <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 p-4">
          <p className="font-semibold">Incident open: {REASON[status.incident.reason] ?? status.incident.reason}</p>
          <p className="mt-1 text-sm">
            Since {sydney(new Date(status.incident.startedAt))}. {status.incident.lotsPaused} lot(s) paused by the watchdog. Lots
            resume automatically once checks pass for a minute, and each close is extended by the pause.
          </p>
        </div>
      ) : (
        <p className="rounded-xl border bg-card p-4 text-sm">No open incident. The watchdog pauses open lots if the database or live updates fail.</p>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardContent className="p-5">
          <p className="text-sm text-muted-foreground">Worker</p>
          <p className={`mt-1 text-2xl font-semibold ${workerOk ? "" : "text-destructive"}`}>{workerOk ? "Running" : "Not seen"}</p>
          <p className="mt-1 text-xs text-muted-foreground">{worker ? `Last heartbeat ${worker.seenSecondsAgo}s ago` : "No heartbeat recorded"}</p>
        </CardContent></Card>
        <Card><CardContent className="p-5">
          <p className="text-sm text-muted-foreground">Live updates waiting</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">{status.relayBacklog}</p>
          <p className="mt-1 text-xs text-muted-foreground">{status.relayBacklog ? `Oldest ${Math.round(status.relayLagMs / 1000)}s` : "Nothing queued"}</p>
        </CardContent></Card>
        <Card><CardContent className="p-5">
          <p className="text-sm text-muted-foreground">Closed lots audited</p>
          <p className={`mt-1 text-2xl font-semibold tabular-nums ${audit.failed ? "text-destructive" : ""}`}>
            {audit.failed ? `${audit.failed} failed` : audit.audited}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {audit.last ? `Hash chain and every decision re-checked. Last run ${sydney(audit.last)}` : "No lots audited yet"}
          </p>
        </CardContent></Card>
        <Card><CardContent className="p-5">
          <p className="text-sm text-muted-foreground">Database</p>
          <p className="mt-1 text-2xl font-semibold">Up</p>
          <p className="mt-1 text-xs text-muted-foreground">This page loaded from it</p>
        </CardContent></Card>
      </div>

      <section>
        <h2 className="font-sora text-lg font-semibold">Workers</h2>
        <ul className="mt-2 divide-y rounded-xl border bg-card text-sm">
          {status.workers.length === 0 && <li className="p-3 text-muted-foreground">None recorded.</li>}
          {status.workers.map((w) => (
            <li key={w.nodeId} className="flex justify-between gap-4 p-3">
              <span className="font-mono text-xs">{w.nodeId}</span>
              <span className="text-muted-foreground">seen {w.seenSecondsAgo}s ago</span>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2 className="font-sora text-lg font-semibold">Recent incidents</h2>
        <ul className="mt-2 divide-y rounded-xl border bg-card text-sm">
          {recent.rows.length === 0 && <li className="p-3 text-muted-foreground">None.</li>}
          {recent.rows.map((r) => (
            <li key={r.id} className="flex flex-wrap justify-between gap-2 p-3">
              <span className="font-medium">{REASON[r.reason] ?? r.reason}</span>
              <span className="text-muted-foreground">
                {sydney(r.started_at)} to {r.resolved_at ? sydney(r.resolved_at) : "now"} · {r.lots_paused} lot(s) paused
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
