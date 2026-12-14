/**
 * HarnessBid engine worker: opens and closes lots on time and relays lot updates
 * to Supabase Realtime. Run one or more alongside the web app:
 *   npm run engine:worker
 * Needs HARNESSBID_DATABASE_URL, NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.
 */
import { getEnginePool } from "../lib/auction/db"
import { relayOutbox, supabaseBroadcastPublisher } from "../lib/auction/relay"
import { runScheduler } from "../lib/auction/scheduler"

const TICK_MS = Number(process.env.ENGINE_TICK_MS ?? 500)

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required")
  const pool = getEnginePool()
  const publisher = supabaseBroadcastPublisher(url, key)
  let running = true
  const stop = () => {
    running = false
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)

  console.log(`engine worker started (tick ${TICK_MS} ms)`)
  while (running) {
    try {
      const { opened, closed } = await runScheduler(pool)
      if (opened.length || closed.length) console.log(JSON.stringify({ opened, closed }))
      while ((await relayOutbox(pool, publisher)) > 0) {
        // Drain the backlog before sleeping.
      }
    } catch (error) {
      console.error("engine tick failed", error)
    }
    await new Promise((resolve) => setTimeout(resolve, TICK_MS))
  }
  await pool.end()
  console.log("engine worker stopped")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
