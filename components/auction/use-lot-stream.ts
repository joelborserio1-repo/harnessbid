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

const POLL_AFTER_MS = 6_000
const POLL_EVERY_MS = 5_000

function pick(x: Partial<LotLive> & { seq: number }): Partial<LotLive> & { seq: number } {
  const { lotId, status, outcome, seq, closesAt, priceCents, minimumNextBidCents, reserveMet, bidCount } = x
  return Object.fromEntries(
    Object.entries({ lotId, status, outcome, seq, closesAt, priceCents, minimumNextBidCents, reserveMet, bidCount }).filter(([, v]) => v !== undefined),
  ) as Partial<LotLive> & { seq: number }
}

/**
 * Keeps a lot's public state current: Server-Sent Events first, polling if the stream
 * can't connect (some proxies block it). Updates are applied only when their `seq` is
 * newer, so repeats and out-of-order deliveries are harmless.
 */
export function useLotStream(initial: LotLive, onNewer?: () => void) {
  const [lot, setLot] = useState(initial)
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
      apply(await res.json())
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

    const source = typeof EventSource !== "undefined" ? new EventSource(`${BASE}/api/lots/${initial.lotId}/stream`) : null
    if (!source) startPolling()
    else {
      fallbackTimer = setTimeout(startPolling, POLL_AFTER_MS)
      source.addEventListener("lot", (e) => {
        const data = JSON.parse((e as MessageEvent).data) as LotLive & { serverNow?: number }
        if (data.serverNow) setClockOffset(data.serverNow - Date.now())
        apply(data)
        if (fallbackTimer) clearTimeout(fallbackTimer)
        fallbackTimer = null
        stopPolling()
        setConnection("live")
      })
      source.onerror = () => {
        if (disposed) return
        setConnection(pollTimer ? "polling" : "connecting")
        fallbackTimer ??= setTimeout(startPolling, POLL_AFTER_MS)
      }
    }

    // Phones suspend background tabs; catch up as soon as the page is visible again.
    const onVisible = () => {
      if (document.visibilityState === "visible") void poll()
    }
    document.addEventListener("visibilitychange", onVisible)

    return () => {
      disposed = true
      source?.close()
      stopPolling()
      if (fallbackTimer) clearTimeout(fallbackTimer)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [initial.lotId, finished, apply])

  return { lot, apply, connection: finished ? ("live" as Connection) : connection, clockOffset }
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
