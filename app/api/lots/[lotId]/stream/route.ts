import { getEnginePool } from "@/lib/auction/db"
import { publicView } from "@/lib/auction/engine"
import { LotNotFoundError, readLot } from "@/lib/auction/store"
import { getHub } from "@/lib/realtime/hub"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEARTBEAT_MS = 15_000

/**
 * GET /api/lots/:lotId/stream  Server-Sent Events. Sends the public lot state straight
 * away, then every change. Each `lot` event carries `serverNow` so the browser can correct
 * its countdown for clock differences. Public data only: no maximums, no bidder identities.
 */
export async function GET(request: Request, { params }: { params: Promise<{ lotId: string }> }) {
  const { lotId } = await params
  if (!UUID.test(lotId)) return new Response("lot_not_found", { status: 404 })
  const pool = getEnginePool()
  const hub = getHub()

  const current = async () => publicView(await readLot(pool, lotId))
  let first
  try {
    first = await current()
  } catch (error) {
    if (error instanceof LotNotFoundError) return new Response("lot_not_found", { status: 404 })
    throw error
  }

  const encoder = new TextEncoder()
  let cleanup = () => {}
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true
      const send = (chunk: string) => {
        if (!open) return
        try {
          controller.enqueue(encoder.encode(chunk))
        } catch {
          cleanup()
        }
      }
      const sendLot = (lot: unknown) => send(`event: lot\ndata: ${JSON.stringify({ ...(lot as object), serverNow: Date.now() })}\n\n`)

      send(`retry: 3000\n\n`)
      sendLot(first)
      const unsubscribe = hub.subscribe(`lot:${lotId}`, (message) => {
        if (message.kind === "update") sendLot(message.payload)
        else current().then(sendLot, () => undefined)
      })
      // A change committed between the first read and subscribing would otherwise be
      // missed; read once more now that we're subscribed (the browser ignores old seqs).
      hub.ready().then(current).then(sendLot, () => undefined)
      const heartbeat = setInterval(() => send(`: ping ${Date.now()}\n\n`), HEARTBEAT_MS)
      cleanup = () => {
        if (!open) return
        open = false
        clearInterval(heartbeat)
        unsubscribe()
        try {
          controller.close()
        } catch {
          // Already closed.
        }
      }
      request.signal.addEventListener("abort", cleanup)
    },
    cancel() {
      cleanup()
    },
  })

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      // Stops nginx and similar proxies from buffering the stream.
      "x-accel-buffering": "no",
    },
  })
}
