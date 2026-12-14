/**
 * Outbox relay: moves committed lot updates from engine_outbox to the real-time
 * service. Delivery is at-least-once; clients ignore any update whose `seq` is not
 * newer than what they already show.
 */
import type { Pool } from "pg"

export interface OutboxMessage {
  id: string
  topic: string
  payload: unknown
}

export interface Publisher {
  publish(messages: OutboxMessage[]): Promise<void>
}

/** Publishes one batch. Returns how many messages were sent (0 when idle). */
export async function relayOutbox(pool: Pool, publisher: Publisher, batchSize = 100): Promise<number> {
  const client = await pool.connect()
  try {
    await client.query("begin")
    // SKIP LOCKED lets a second relay run safely; each message goes to one relay.
    const { rows } = await client.query<OutboxMessage>(
      `select id::text, topic, payload from public.engine_outbox
        where published_at is null order by id limit $1 for update skip locked`,
      [batchSize],
    )
    if (rows.length) {
      await publisher.publish(rows)
      await client.query(`update public.engine_outbox set published_at = now() where id = any($1::bigint[])`, [
        rows.map((r) => r.id),
      ])
    }
    await client.query("commit")
    return rows.length
  } catch (error) {
    // Not marked published, so the batch is retried on the next tick.
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/**
 * Supabase Realtime broadcast over HTTP. Browsers subscribe to the channel named
 * by the topic (e.g. `lot:<id>`) and receive `lot_update` events.
 * Needs the service role key: run only in the server-side worker.
 */
export function supabaseBroadcastPublisher(supabaseUrl: string, serviceRoleKey: string): Publisher {
  return {
    async publish(messages) {
      const response = await fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          apikey: serviceRoleKey,
          authorization: `Bearer ${serviceRoleKey}`,
        },
        body: JSON.stringify({
          messages: messages.map((m) => ({ topic: m.topic, event: "lot_update", payload: m.payload, private: false })),
        }),
      })
      if (!response.ok) throw new Error(`Realtime broadcast failed: ${response.status} ${await response.text()}`)
    },
  }
}
