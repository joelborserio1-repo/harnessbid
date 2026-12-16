"use client"

import { useCallback, useEffect, useRef, useState } from "react"

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? ""

/** Public lot state as sent by GET /api/lots/:id, the stream, and bid responses. */
export interface LotLive {
  lotId: string
  status: "scheduled" | "open" | "paused" | "closed" | "withdrawn"
  outcome: "sold" | "passed_in" | null
  seq: number
  closesAt: number
  priceCents: number | null
  minimumNextBidCents: number
  reserveMet: boolean | null
  bidCount: number
  /** The platform watchdog (not the auctioneer) paused bidding. */
  pausedByPlatform?: boolean
}

export type Connection = "connecting" | "live" | "polling"

/** A message from HarnessBid staff to everyone in the sale (control room). */
export interface SaleAnnouncement {
  id: string
  body: string
  at: number
}

type Incoming = LotLive & { serverNow?: number; announcement?: SaleAnnouncement }

const POLL_AFTER_MS = 6_000
/** Set to use Centrifugo (WebSocket) instead of the app's own SSE stream. */
const CENTRIFUGO_URL = process.env.NEXT_PUBLIC_CENTRIFUGO_URL
const POLL_EVERY_MS = 5_000

function pick(x: Partial<LotLive> & { seq: number }): Partial<LotLive> & { seq: number } {
  const { lotId, status, outcome, seq, closesAt, priceCents, minimumNextBidCents, reserveMet, bidCount, pausedByPlatform } = x
  return Object.fromEntries(
    Object.entries({ lotId, status, outcome, seq, closesAt, priceCents, minimumNextBidCents, reserveMet, bidCount, pausedByPlatform }).filter(
      ([, v]) => v !== undefined,
    ),
  ) as Partial<LotLive> & { seq: number }
}

interface FeedHandlers {
  /** A lot update arrived (may be a repeat; `apply` drops anything not newer). */
  onLot: (lot: Incoming) => void
  /** Connected (or reconnected); missed updates may need fetching. */
  onLive: (resync: boolean) => void
  onTrouble: () => void
}

/** The app's own Server-Sent Events stream (default). Returns a close function. */
function openSseFeed(lotId: string, h: FeedHandlers): (() => void) | null {
  if (typeof EventSource === "undefined") return null
  const source = new EventSource(`${BASE}/api/lots/${lotId}/stream`)
  source.addEventListener("lot", (e) => {
    // The stream sends the full current state on every (re)connect, so no resync is needed.
    h.onLot(JSON.parse((e as MessageEvent).data))
    h.onLive(false)
  })
  source.onerror = () => h.onTrouble()
  return () => source.close()
}

/** Centrifugo WebSocket channel `lot:<id>`, loaded only when configured. */
function openCentrifugoFeed(url: string, lotId: string, h: FeedHandlers): () => void {
  let closed = false
  let close = () => {
    closed = true
  }
  import("centrifuge")
    .then(({ Centrifuge }) => {
      if (closed) return
      const client = new Centrifuge(url)
      const sub = client.newSubscription(`lot:${lotId}`)
      sub.on("publication", (ctx) => h.onLot(ctx.data as LotLive))
      // After any (re)subscribe, fetch the current state in case updates were missed
      // beyond what the channel history could recover.
      sub.on("subscribed", (ctx) => h.onLive(!ctx.recovered))
      sub.on("error", () => h.onTrouble())
      client.on("disconnected", () => h.onTrouble())
      client.on("connecting", () => h.onTrouble())
      sub.subscribe()
      client.connect()
      close = () => {
        sub.unsubscribe()
        client.disconnect()
      }
    })
    .catch(() => h.onTrouble())
  return () => close()
}

/**
 * Keeps a lot's public state current: a live feed first (the app's SSE stream, or
 * Centrifugo when NEXT_PUBLIC_CENTRIFUGO_URL is set), polling if it can't connect (some
 * proxies block it). Updates are applied only when their `seq` is newer, so repeats and
 * out-of-order deliveries are harmless.
 */
export function useLotStream(initial: LotLive, onNewer?: () => void, initialAnnouncement: SaleAnnouncement | null = null) {
  const [lot, setLot] = useState(initial)
  const [announcement, setAnnouncement] = useState<SaleAnnouncement | null>(initialAnnouncement)
  // Messages carry no newer lot state, so they're taken whatever their seq; the newest wins.
  const takeAnnouncement = useCallback((a: SaleAnnouncement | null | undefined) => {
    if (!a) return
    setAnnouncement((prev) => (!prev || a.at >= prev.at ? a : prev))
  }, [])
  useEffect(() => {
    takeAnnouncement(initialAnnouncement)
  }, [initialAnnouncement?.id, takeAnnouncement]) // eslint-disable-line react-hooks/exhaustive-deps
  const [connection, setConnection] = useState<Connection>("connecting")
  // Server clock minus browser clock, so countdowns are right on a wrong phone clock.
  const [clockOffset, setClockOffset] = useState(0)
  const seqRef = useRef(initial.seq)
  const onNewerRef = useRef(onNewer)
  onNewerRef.current = onNewer

  const apply = useCallback((next: Partial<LotLive> & { seq: number }, notify = true) => {
    if (typeof next.seq !== "number" || next.seq <= seqRef.current) return
    seqRef.current = next.seq
    setLot((prev) => ({ ...prev, ...pick(next) }))
    if (notify) onNewerRef.current?.()
  }, [])

  // Server re-renders (router.refresh) bring fresh props; take them if newer.
  const initialRef = useRef(initial)
  initialRef.current = initial
  useEffect(() => {
    apply(initialRef.current, false)
  }, [initial.seq, apply])

  const finished = lot.status === "closed" || lot.status === "withdrawn"

  useEffect(() => {
    if (finished) return
    let pollTimer: ReturnType<typeof setInterval> | null = null
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null
    let disposed = false

    const poll = async () => {
      const res = await fetch(`${BASE}/api/lots/${initial.lotId}`, { cache: "no-store" }).catch(() => null)
      if (!res?.ok || disposed) return
      const data = (await res.json()) as Incoming
      if (data.serverNow) setClockOffset(data.serverNow - Date.now())
      takeAnnouncement(data.announcement)
      apply(data)
    }
    const startPolling = () => {
      if (pollTimer || disposed) return
      setConnection("polling")
      void poll()
      pollTimer = setInterval(poll, POLL_EVERY_MS)
    }
    const stopPolling = () => {
      if (pollTimer) clearInterval(pollTimer)
      pollTimer = null
    }

    const handlers: FeedHandlers = {
      onLot: (data) => {
        if (data.serverNow) setClockOffset(data.serverNow - Date.now())
        takeAnnouncement(data.announcement)
        apply(data)
      },
      onLive: (resync) => {
        if (fallbackTimer) clearTimeout(fallbackTimer)
        fallbackTimer = null
        stopPolling()
        setConnection("live")
        if (resync) void poll()
      },
      onTrouble: () => {
        if (disposed) return
        setConnection(pollTimer ? "polling" : "connecting")
        fallbackTimer ??= setTimeout(startPolling, POLL_AFTER_MS)
      },
    }
    const closeFeed = CENTRIFUGO_URL ? openCentrifugoFeed(CENTRIFUGO_URL, initial.lotId, handlers) : openSseFeed(initial.lotId, handlers)
    if (!closeFeed) startPolling()
    else fallbackTimer = setTimeout(startPolling, POLL_AFTER_MS)

    // Phones suspend background tabs; catch up as soon as the page is visible again.
    const onVisible = () => {
      if (document.visibilityState === "visible") void poll()
    }
    document.addEventListener("visibilitychange", onVisible)

    return () => {
      disposed = true
      closeFeed?.()
      stopPolling()
      if (fallbackTimer) clearTimeout(fallbackTimer)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [initial.lotId, finished, apply, takeAnnouncement])

  return { lot, apply, connection: finished ? ("live" as Connection) : connection, clockOffset, announcement }
}

/**
 * Ticks once a second; returns server-corrected "now". Null on the server and during the
 * first browser render, so the countdown can't cause a hydration mismatch.
 */
export function useNow(clockOffset: number): number | null {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now() + clockOffset)
    const t = setInterval(() => setNow(Date.now() + clockOffset), 1000)
    return () => clearInterval(t)
  }, [clockOffset])
  return now
}
