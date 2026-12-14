/**
 * Real-time hub: one Postgres LISTEN connection per app server process. The worker's
 * outbox relay sends lot updates with pg_notify (see lib/auction/relay.ts); the hub hands
 * each one to the browsers on this server that are watching that lot (Server-Sent Events,
 * app/api/lots/[lotId]/stream).
 *
 * Delivery is best effort: if the LISTEN connection drops, updates sent while it was down
 * are missed, so the hub reports `resync` to every subscriber after reconnecting and the
 * stream sends the lot's current state again.
 */
import { Client } from "pg"
import { LOT_UPDATES_CHANNEL } from "../auction/relay"

export type HubMessage = { kind: "update"; payload: unknown } | { kind: "resync" }
type Listener = (message: HubMessage) => void

export class RealtimeHub {
  private listeners = new Map<string, Set<Listener>>()
  private client: Client | null = null
  private connecting: Promise<void> | null = null
  private retryMs = 500
  private closed = false

  constructor(private readonly connectionString: string) {}

  /** Starts listening (if not already) and calls `listener` for every message on `topic`. */
  subscribe(topic: string, listener: Listener): () => void {
    let set = this.listeners.get(topic)
    if (!set) this.listeners.set(topic, (set = new Set()))
    set.add(listener)
    void this.ensureConnected()
    return () => {
      set!.delete(listener)
      if (set!.size === 0) this.listeners.delete(topic)
    }
  }

  subscriberCount(): number {
    let n = 0
    for (const set of this.listeners.values()) n += set.size
    return n
  }

  /** Resolves once the LISTEN connection is up. */
  ready(): Promise<void> {
    return this.ensureConnected()
  }

  async close(): Promise<void> {
    this.closed = true
    const c = this.client
    this.client = null
    await c?.end().catch(() => undefined)
  }

  private ensureConnected(): Promise<void> {
    if (this.client || this.closed) return Promise.resolve()
    this.connecting ??= this.connect().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private async connect(): Promise<void> {
    const client = new Client({ connectionString: this.connectionString })
    client.on("notification", (n) => {
      if (n.channel !== LOT_UPDATES_CHANNEL || !n.payload) return
      try {
        const { topic, payload } = JSON.parse(n.payload) as { topic: string; payload: unknown }
        this.dispatch(topic, { kind: "update", payload })
      } catch {
        // Ignore malformed messages.
      }
    })
    const dropped = () => {
      if (this.client !== client) return
      this.client = null
      client.end().catch(() => undefined)
      this.scheduleReconnect()
    }
    client.on("error", dropped)
    client.on("end", dropped)
    try {
      await client.connect()
      await client.query(`listen ${LOT_UPDATES_CHANNEL}`)
    } catch (error) {
      client.end().catch(() => undefined)
      console.error("realtime hub: could not listen", (error as Error).message)
      this.scheduleReconnect()
      return
    }
    const wasReconnect = this.retryMs > 500
    this.client = client
    this.retryMs = 500
    if (wasReconnect) for (const topic of this.listeners.keys()) this.dispatch(topic, { kind: "resync" })
  }

  private scheduleReconnect() {
    if (this.closed || this.listeners.size === 0) {
      this.retryMs = Math.max(this.retryMs, 1000)
      return
    }
    const wait = this.retryMs
    this.retryMs = Math.min(this.retryMs * 2, 15_000)
    setTimeout(() => void this.ensureConnected(), wait).unref?.()
  }

  private dispatch(topic: string, message: HubMessage) {
    for (const listener of this.listeners.get(topic) ?? []) {
      try {
        listener(message)
      } catch {
        // One broken subscriber must not stop the others.
      }
    }
  }
}

declare global {
  // Survives Next.js dev hot reloads so we keep one LISTEN connection.
  var __harnessbidHub: RealtimeHub | undefined
}

export function getHub(): RealtimeHub {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error("DATABASE_URL is not set")
  globalThis.__harnessbidHub ??= new RealtimeHub(url)
  return globalThis.__harnessbidHub
}
