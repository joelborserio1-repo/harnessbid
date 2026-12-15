/**
 * Publishes committed lot updates to Centrifugo (open-source real-time server, Apache-2.0)
 * through its HTTP API. Optional: used when CENTRIFUGO_API_URL and CENTRIFUGO_API_KEY are
 * set; otherwise updates go through Postgres NOTIFY to the app's own SSE stream.
 *
 * Centrifugo holds the WebSocket connections, so app servers no longer carry them, and its
 * channel history lets a reconnecting phone recover what it missed. It only ever receives
 * the public lot view (no maximums, no bidder identities), after the bid has committed.
 */
import type { OutboxMessage, Publisher } from "../auction/relay"

export class CentrifugoError extends Error {}

export function centrifugoPublisher(opts: {
  apiUrl: string
  apiKey: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Publisher {
  const endpoint = `${opts.apiUrl.replace(/\/+$/, "")}/api/batch`
  const doFetch = opts.fetchImpl ?? fetch
  return {
    async publish(messages: OutboxMessage[]) {
      if (!messages.length) return
      const res = await doFetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": opts.apiKey },
        body: JSON.stringify({ commands: messages.map((m) => ({ publish: { channel: m.topic, data: m.payload } })) }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 3_000),
      })
      if (!res.ok) throw new CentrifugoError(`Centrifugo returned HTTP ${res.status}`)
      const body = (await res.json().catch(() => null)) as { replies?: { error?: { code: number; message: string } }[] } | null
      const failed = body?.replies?.find((r) => r.error)
      if (!body?.replies || body.replies.length !== messages.length) throw new CentrifugoError("Centrifugo gave an unexpected reply")
      // Any failure fails the batch; the relay retries it, and clients ignore repeats by seq.
      if (failed?.error) throw new CentrifugoError(`Centrifugo publish failed: ${failed.error.code} ${failed.error.message}`)
    },
  }
}

/** Publishes to each in turn (e.g. NOTIFY for SSE clients, then Centrifugo). */
export function fanoutPublisher(...publishers: Publisher[]): Publisher {
  return {
    async publish(messages) {
      for (const p of publishers) await p.publish(messages)
    },
  }
}
