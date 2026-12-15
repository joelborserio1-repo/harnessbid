/** Chooses how the worker's outbox relay sends lot updates (see relay.ts and centrifugo.ts). */
import type { Pool } from "pg"
import { pgNotifyPublisher, type Publisher } from "../auction/relay"
import { centrifugoPublisher, fanoutPublisher } from "./centrifugo"

export function realtimePublisher(pool: Pool): { publisher: Publisher; kind: "postgres-notify" | "postgres-notify+centrifugo" } {
  const notify = pgNotifyPublisher(pool)
  const apiUrl = process.env.CENTRIFUGO_API_URL
  const apiKey = process.env.CENTRIFUGO_API_KEY
  if (!apiUrl || !apiKey) return { publisher: notify, kind: "postgres-notify" }
  // NOTIFY too, so browsers still on the SSE stream keep working during a switch-over.
  return { publisher: fanoutPublisher(notify, centrifugoPublisher({ apiUrl, apiKey })), kind: "postgres-notify+centrifugo" }
}
