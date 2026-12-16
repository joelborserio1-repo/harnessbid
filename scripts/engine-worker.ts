/**
 * HarnessBid worker: opens and closes lots on time, relays lot updates to browsers
 * (Postgres NOTIFY -> app servers -> Server-Sent Events), turns lot events into
 * notifications, and sends queued email (alerts and email via the pg-boss job queue).
 * Run alongside the web app:
 *   npm run worker
 * Needs DATABASE_URL. Several workers can run at once safely.
 */
import { getPool } from "../lib/db/pool"
import { relayOutbox } from "../lib/auction/relay"
import { realtimePublisher } from "../lib/realtime/publisher"
import { runScheduler } from "../lib/auction/scheduler"
import { enqueueLotEvents, processLotEvents, sendClosingSoonAlerts } from "../lib/notify/lot-notifier"
import { enqueuePendingEmails, logTransport, sendPendingEmails } from "../lib/notify/send"
import { startBoss, type PgBoss } from "../lib/jobs/boss"
import { emailEnqueuer, lotEventEnqueuer, startJobWorkers } from "../lib/jobs/handlers"
import { syncSaleStatuses } from "../lib/sales"
import { runSettlementStep } from "../lib/settlements"
import { expireOffers } from "../lib/private-treaty"
import { Watchdog } from "../lib/ops/watchdog"
import { auditLots } from "../lib/ops/audit"
import { log } from "../lib/ops/log"
import { flushWorkerSentry, initWorkerSentry } from "../lib/ops/sentry-worker"

const TICK_MS = Number(process.env.WORKER_TICK_MS ?? 500)

type Step = { name: string; every: number; run: () => Promise<unknown> }

async function main() {
  const sentry = initWorkerSentry()
  const pool = getPool()
  const { publisher, kind: realtime } = realtimePublisher(pool)
  const watchdog = new Watchdog(pool)
  const transport = logTransport

  // Alerts and email go through the pg-boss job queue (retries, backoff, dead letters).
  // If it can't start, they're sent inline instead so nothing is dropped.
  let boss: PgBoss | null = null
  try {
    boss = await startBoss()
    await startJobWorkers(boss, pool, transport)
  } catch (error) {
    log.error("job queue unavailable; sending alerts and email inline", { error })
    boss = null
  }
  const enqueueEvents = boss ? lotEventEnqueuer(boss) : null
  const enqueueEmails = boss ? emailEnqueuer(boss) : null
  const steps: Step[] = [
    // The watchdog runs first: after an outage it must pause lots before the scheduler closes them.
    { name: "watchdog", every: 1, run: () => watchdog.tick() },
    { name: "scheduler", every: 1, run: () => runScheduler(pool, 100, { open: !watchdog.incidentOpen }) },
    {
      name: "relay",
      every: 1,
      run: async () => {
        while ((await relayOutbox(pool, publisher)) > 0) {
          // Drain the backlog before sleeping.
        }
      },
    },
    {
      name: "notifier",
      every: 2,
      run: async () => {
        const step = enqueueEvents ? () => enqueueLotEvents(pool, enqueueEvents) : () => processLotEvents(pool)
        while ((await step()) > 0) {
          // Catch up on a backlog before sleeping.
        }
      },
    },
    { name: "closing-soon", every: 20, run: () => sendClosingSoonAlerts(pool) },
    // Opens a settlement for each sold lot, sends overdue notices, applies held bank-detail changes.
    { name: "settlements", every: 4, run: () => runSettlementStep(pool) },
    { name: "sale-status", every: 4, run: () => syncSaleStatuses(pool) },
    // Lapses private-treaty offers nobody answered in time and tells both sides.
    { name: "offer-expiry", every: 20, run: () => expireOffers(pool) },
    {
      name: "email",
      every: 4,
      run: () => (enqueueEmails ? enqueuePendingEmails(pool, enqueueEmails) : sendPendingEmails(pool, transport)),
    },
    // Audits each lot's log once it closes (about every 10 minutes); `npm run audit:lots -- --all` re-checks everything.
    { name: "audit", every: 1200, run: () => auditLots(pool) },
  ]

  let running = true
  const stop = () => {
    running = false
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
  log.info("worker started", { tickMs: TICK_MS, node: watchdog.nodeId, sentry, jobQueue: boss ? "pg-boss" : "inline", realtime })

  for (let tick = 0; running; tick++) {
    for (const step of steps) {
      if (tick % step.every !== 0) continue
      try {
        const result = await step.run()
        if (step.name === "watchdog") {
          const w = result as Awaited<ReturnType<Watchdog["tick"]>>
          if (w.paused.length || w.resumed.length || w.resolvedIncident || w.faults.length) {
            const fields = { faults: w.faults, incident: w.incident?.id ?? null, paused: w.paused, resumed: w.resumed, resolved: w.resolvedIncident }
            if (w.faults.length) log.warn("watchdog fault", fields)
            else log.info("watchdog update", fields)
          }
        }
        if (step.name === "audit") {
          const a = result as Awaited<ReturnType<typeof auditLots>>
          for (const f of a.failed) log.error("lot audit failed", { lotId: f.lotId, problems: f.problems, error: new Error(`Lot ${f.lotId} failed its audit`) })
        }
        if (step.name === "scheduler") {
          const r = result as { opened: string[]; closed: string[] }
          if (r.opened.length || r.closed.length) log.info("lots opened or closed", { opened: r.opened, closed: r.closed })
        }
      } catch (error) {
        log.error("worker step failed", { step: step.name, error })
      }
    }
    await new Promise((resolve) => setTimeout(resolve, TICK_MS))
  }
  // Let in-flight jobs finish; unfinished ones are picked up again by the next worker.
  await boss?.stop({ graceful: true, timeout: 10_000 }).catch((error) => log.warn("job queue stop failed", { err: String(error) }))
  await pool.end()
  log.info("worker stopped")
  await flushWorkerSentry()
}

main().catch(async (error) => {
  log.error("worker crashed", { error })
  await flushWorkerSentry()
  process.exit(1)
})
