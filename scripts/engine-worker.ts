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

const TICK_MS = Number(process.env.WORKER_TICK_MS ?? 500)

type Step = { name: string; every: number; run: () => Promise<unknown> }

async function main() {
  const pool = getPool()
  const publisher = pgNotifyPublisher(pool)
  const steps: Step[] = [
    { name: "scheduler", every: 1, run: () => runScheduler(pool) },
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
    { name: "sale-status", every: 4, run: () => syncSaleStatuses(pool) },
    { name: "email", every: 4, run: () => sendPendingEmails(pool, logTransport) },
  ]

  let running = true
  const stop = () => {
    running = false
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
  console.log(`HarnessBid worker started (tick ${TICK_MS} ms)`)

  for (let tick = 0; running; tick++) {
    for (const step of steps) {
      if (tick % step.every !== 0) continue
      try {
        const result = await step.run()
        if (step.name === "scheduler") {
          const r = result as { opened: string[]; closed: string[] }
          if (r.opened.length || r.closed.length) console.log(JSON.stringify(r))
        }
      } catch (error) {
        console.error(`worker step ${step.name} failed`, error)
      }
    }
    await new Promise((resolve) => setTimeout(resolve, TICK_MS))
  }
  await pool.end()
  console.log("HarnessBid worker stopped")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
