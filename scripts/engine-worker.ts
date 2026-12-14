/**
 * HarnessBid worker: opens and closes lots on time, relays lot updates to browsers
 * (Postgres NOTIFY -> app servers -> Server-Sent Events), turns lot events into
 * notifications, and sends queued email. Run alongside the web app:
 *   npm run worker
 * Needs DATABASE_URL. Several workers can run at once safely.
 */
import { getPool } from "../lib/db/pool"
import { pgNotifyPublisher, relayOutbox } from "../lib/auction/relay"
import { runScheduler } from "../lib/auction/scheduler"
import { processLotEvents, sendClosingSoonAlerts } from "../lib/notify/lot-notifier"
import { logTransport, sendPendingEmails } from "../lib/notify/send"
import { syncSaleStatuses } from "../lib/sales"
import { runSettlementStep } from "../lib/settlements"
import { Watchdog } from "../lib/ops/watchdog"
import { auditLots } from "../lib/ops/audit"
import { log } from "../lib/ops/log"
import { flushWorkerSentry, initWorkerSentry } from "../lib/ops/sentry-worker"

const TICK_MS = Number(process.env.WORKER_TICK_MS ?? 500)

type Step = { name: string; every: number; run: () => Promise<unknown> }

async function main() {
  const sentry = initWorkerSentry()
  const pool = getPool()
  const publisher = pgNotifyPublisher(pool)
  const watchdog = new Watchdog(pool)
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
        while ((await processLotEvents(pool)) > 0) {
          // Catch up on a backlog before sleeping.
        }
      },
    },
    { name: "closing-soon", every: 20, run: () => sendClosingSoonAlerts(pool) },
    // Opens a settlement for each sold lot, sends overdue notices, applies held bank-detail changes.
    { name: "settlements", every: 4, run: () => runSettlementStep(pool) },
    { name: "sale-status", every: 4, run: () => syncSaleStatuses(pool) },
    { name: "email", every: 4, run: () => sendPendingEmails(pool, logTransport) },
    // Audits each lot's log once it closes (about every 10 minutes); `npm run audit:lots -- --all` re-checks everything.
    { name: "audit", every: 1200, run: () => auditLots(pool) },
  ]

  let running = true
  const stop = () => {
    running = false
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
  log.info("worker started", { tickMs: TICK_MS, node: watchdog.nodeId, sentry })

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
  await pool.end()
  log.info("worker stopped")
  await flushWorkerSentry()
}

main().catch(async (error) => {
  log.error("worker crashed", { error })
  await flushWorkerSentry()
  process.exit(1)
})
