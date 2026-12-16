"use client"

import { useEffect, useRef, useState, useTransition } from "react"
import Link from "next/link"
import { AlertCircle, CheckCircle2, Gavel, Heart, Loader2, Radio, Shield, Timer, Users } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { setWatchingAction } from "@/app/actions/watchlist"
import type { BidHistoryEntry, LotViewer } from "@/lib/lot-viewer"
import type { Connection, LotLive } from "./use-lot-stream"

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? ""
const SALE_TZ = "Australia/Sydney"

export const money = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? "-" : `A$${(cents / 100).toLocaleString("en-AU", { maximumFractionDigits: 0 })}`

function sydneyTime(ms: number) {
  return new Intl.DateTimeFormat("en-AU", { timeZone: SALE_TZ, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(ms)
}

function countdown(ms: number | null) {
  if (ms === null || Number.isNaN(ms)) return "--"
  if (ms <= 0) return "0s"
  const s = Math.floor(ms / 1000)
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m ${sec.toString().padStart(2, "0")}s`
  return `${m}m ${sec.toString().padStart(2, "0")}s`
}

export interface LiveLotProps {
  title: string
  lotNumber: number
  opensAt: number
  softCloseMs: number
  saleSlug: string
  lot: LotLive
  viewer: LotViewer
  now: number | null
  connection: Connection
  /** Distinguishes the mobile and desktop copies of the card (element ids). */
  idSuffix: string
  watchers: number
  views: number
  onBidResult: (lot: LotLive) => void
}

/** Headline status: what's happening on this lot right now. */
function StatusBlock({ lot, opensAt, now, softCloseMs }: Pick<LiveLotProps, "lot" | "opensAt" | "now" | "softCloseMs">) {
  if (lot.status === "scheduled") {
    return (
      <div>
        <p className="mb-1 flex items-center gap-1 text-sm text-muted-foreground"><Timer className="h-4 w-4" /> Bidding opens in</p>
        <p className="font-mono text-3xl font-bold tabular-nums">{countdown(now === null ? null : opensAt - now)}</p>
        <p className="mt-1 text-xs text-muted-foreground">{sydneyTime(opensAt)} Sydney time · closes {sydneyTime(lot.closesAt)}</p>
      </div>
    )
  }
  if (lot.status === "open") {
    const left = now === null ? null : lot.closesAt - now
    const closing = left !== null && left <= softCloseMs
    return (
      <div aria-live="polite">
        <p className="mb-1 flex items-center gap-1 text-sm text-muted-foreground"><Timer className="h-4 w-4" /> Closes in</p>
        <p className={`font-mono text-3xl font-bold tabular-nums ${closing ? "text-destructive" : ""}`}>{left === null || left > 0 ? countdown(left) : "Closing…"}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {closing
            ? `Final minutes: a bid now extends the close by ${Math.round(softCloseMs / 60000)} min`
            : `${sydneyTime(lot.closesAt)} Sydney time. Late bids extend the close.`}
        </p>
      </div>
    )
  }
  if (lot.status === "paused") {
    return (
      <p role="status" className="rounded-md bg-secondary p-3 text-sm font-medium">
        {lot.pausedByPlatform
          ? "Bidding is paused while we check a technical problem. No bids are lost, and the close will be extended by the length of the pause."
          : "Bidding is paused by HarnessBid staff. The close time will be extended by the length of the pause when it resumes."}
      </p>
    )
  }
  if (lot.status === "withdrawn") return <p className="rounded-md bg-secondary p-3 text-sm font-medium">This lot was withdrawn from the sale.</p>
  return (
    <div>
      <p className="text-sm text-muted-foreground">Bidding closed {sydneyTime(lot.closesAt)}</p>
      <p className="mt-1 text-2xl font-bold">
        {lot.outcome === "sold" ? `Sold for ${money(lot.priceCents)}` : lot.priceCents ? `Passed in at ${money(lot.priceCents)}` : "Passed in, no bids"}
      </p>
    </div>
  )
}

/** The viewer's own position on the lot. */
function YourPosition({ lot, viewer }: Pick<LiveLotProps, "lot" | "viewer">) {
  if (!viewer.signedIn || viewer.yourMaxCents === null) return null
  const finished = lot.status === "closed"
  if (finished) {
    if (viewer.youLead && lot.outcome === "sold") {
      return <Notice tone="good">You won this lot for {money(lot.priceCents)}. Check your notifications for the next steps.</Notice>
    }
    if (viewer.youLead) {
      return <Notice tone="info">You were the highest bidder, but the reserve wasn&apos;t met. The vendor may contact you to negotiate.</Notice>
    }
    return <Notice tone="info">Another bidder won this lot. Your maximum was {money(viewer.yourMaxCents)}.</Notice>
  }
  if (viewer.youLead) {
    return <Notice tone="good">You&apos;re the highest bidder. Your maximum is {money(viewer.yourMaxCents)}; we&apos;ll bid for you up to that.</Notice>
  }
  return <Notice tone="warn">You&apos;ve been outbid. Your maximum was {money(viewer.yourMaxCents)}.</Notice>
}

function Notice({ tone, children }: { tone: "good" | "warn" | "info" | "error"; children: React.ReactNode }) {
  const styles = {
    good: "border-green-600/30 bg-green-600/10 text-green-800 dark:text-green-300",
    warn: "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200",
    info: "border-border bg-secondary text-foreground",
    error: "border-destructive/40 bg-destructive/10 text-destructive",
  }[tone]
  const Icon = tone === "good" ? CheckCircle2 : AlertCircle
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`flex gap-2 rounded-md border p-3 text-sm ${styles}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div>{children}</div>
    </div>
  )
}

/** Why the viewer can't bid yet, with the one thing to do about it. */
function Gate({ viewer, saleSlug, lotId }: { viewer: LotViewer; saleSlug: string; lotId: string }) {
  const next = encodeURIComponent(`/auctions/${lotId}`)
  if (!viewer.signedIn) {
    return (
      <Button asChild className="w-full bg-accent text-accent-foreground hover:bg-accent/90" size="lg">
        <Link href={`/login?next=${next}`}>Sign in to bid</Link>
      </Button>
    )
  }
  if (viewer.isVendor) return <Notice tone="info">This is your horse, so you can&apos;t bid on it. You&apos;ll be notified when it closes.</Notice>
  if (!viewer.mfaEnabled) {
    return (
      <div className="space-y-2">
        <Notice tone="info">Bidding needs two-factor sign-in with an authenticator app.</Notice>
        <Button asChild variant="outline" className="w-full"><Link href="/account/security">Set up two-factor</Link></Button>
      </div>
    )
  }
  const reg = viewer.registration
  if (!reg) {
    return (
      <Button asChild className="w-full bg-accent text-accent-foreground hover:bg-accent/90" size="lg">
        <Link href={`/sale-events/${saleSlug}/register`}>Register to bid in this sale</Link>
      </Button>
    )
  }
  if (reg.status === "pending") return <Notice tone="info">Your registration for this sale is being reviewed. We&apos;ll email you when it&apos;s approved.</Notice>
  if (reg.status === "rejected") return <Notice tone="info">Your registration for this sale wasn&apos;t approved. Contact us if you think that&apos;s a mistake.</Notice>
  if (reg.status === "suspended") return <Notice tone="error">Bidding is suspended for your account in this sale. Please contact us.</Notice>
  return null
}

const REASONS: Record<string, (ctx: { lot: LotLive; viewer: LotViewer }) => string> = {
  below_minimum: ({ lot }) => `Someone bid first: the minimum is now ${money(lot.minimumNextBidCents)}.`,
  must_raise_maximum: ({ viewer }) => `You're already leading. To raise your maximum, enter more than ${money(viewer.yourMaxCents)}.`,
  lot_not_open: () => "Bidding isn't open on this lot.",
  lot_closed: () => "Bidding has closed on this lot.",
  too_early: () => "Bidding hasn't opened yet.",
  invalid_pause: () => "Bidding isn't open on this lot.",
  invalid_amount: () => "Enter a whole-dollar amount.",
  not_approved: () => "Your registration for this sale isn't approved yet.",
  over_limit: ({ viewer }) => `That's over your bidding limit of ${money(viewer.registration?.limitCents)}. Contact us to raise it.`,
  vendor_connected: () => "You declared a connection to this lot's vendor, so you can't bid on it.",
}

function BidForm({ lot, viewer, onBidResult, idSuffix }: Pick<LiveLotProps, "lot" | "viewer" | "onBidResult" | "idSuffix">) {
  const open = lot.status === "open"
  const minCents = viewer.youLead && viewer.yourMaxCents !== null ? viewer.yourMaxCents + 100 : lot.minimumNextBidCents
  const [amount, setAmount] = useState(String(minCents / 100))
  const [touched, setTouched] = useState(false)
  const [confirmKey, setConfirmKey] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  // A message describes the lot as it was (`seq`); it's hidden once the lot moves on.
  const [message, setMessage] = useState<{ tone: "good" | "warn" | "error"; text: React.ReactNode; seq: number } | null>(null)

  // Keep the suggested amount at the minimum until the bidder types their own.
  useEffect(() => {
    if (!touched) setAmount(String(minCents / 100))
  }, [minCents, touched])

  const cents = Math.round(Number(amount.replace(/[^0-9.]/g, "")) * 100)
  const valid = Number.isFinite(cents) && cents > 0 && cents % 100 === 0
  const tooLow = valid && cents < minCents
  const overLimit = valid && viewer.registration !== null && cents > viewer.registration.limitCents

  async function submit() {
    if (!confirmKey) return
    setSubmitting(true)
    setMessage(null)
    const res = await fetch(`${BASE}/api/lots/${lot.lotId}/bids`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": confirmKey },
      body: JSON.stringify({ maxCents: cents }),
    }).catch(() => null)
    setSubmitting(false)
    if (!res) {
      // Network error: keep the same key so a retry can't place the bid twice.
      setMessage({ tone: "error", seq: lot.seq, text: "Couldn't reach HarnessBid. Check your connection and press Confirm again; your bid won't be placed twice." })
      return
    }
    const body = await res.json().catch(() => ({}))
    setConfirmKey(null)
    if (body.lot) onBidResult(body.lot)
    const seq = body.lot?.seq ?? lot.seq
    if (res.ok && body.ok) {
      setTouched(false)
      setMessage(
        body.lot?.youLead
          ? { tone: "good", seq, text: `Bid placed with a maximum of ${money(cents)}.` }
          : { tone: "warn", seq, text: `Bid placed, but another bidder's maximum is higher. The price is now ${money(body.lot?.priceCents)}.` },
      )
      return
    }
    const reason = body.reason ?? body.error
    const ctx = { lot: body.lot ?? lot, viewer }
    if (reason === "step_up_required" || reason === "mfa_required" || reason === "unauthenticated") {
      setMessage({
        tone: "error",
        seq,
        text: (
          <>
            {body.detail ?? "Please sign in again."}{" "}
            <Link className="underline" href={`/login?next=${encodeURIComponent(`/auctions/${lot.lotId}`)}`}>Sign in</Link>
          </>
        ),
      })
      return
    }
    setMessage({ tone: "error", seq, text: REASONS[reason]?.(ctx) ?? body.detail ?? "Your bid wasn't accepted. Please try again." })
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Bidder {viewer.registration?.paddleNumber ?? "-"} · limit {money(viewer.registration?.limitCents)}
      </p>
      <label className="block text-sm font-medium" htmlFor={`max-${idSuffix}`}>
        Your maximum bid <span className="font-normal text-muted-foreground">({money(minCents)} or more)</span>
      </label>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">A$</span>
          <Input
            id={`max-${idSuffix}`}
            inputMode="numeric"
            className="pl-9 text-lg"
            value={amount}
            disabled={!open || !!confirmKey}
            onChange={(e) => {
              setTouched(true)
              setMessage(null)
              setAmount(e.target.value.replace(/[^0-9]/g, ""))
            }}
          />
        </div>
        {!confirmKey && (
          <Button
            className="bg-accent text-accent-foreground hover:bg-accent/90"
            size="lg"
            disabled={!open || !valid || tooLow || overLimit}
            onClick={() => setConfirmKey(crypto.randomUUID())}
          >
            <Gavel className="mr-1 h-4 w-4" /> Bid
          </Button>
        )}
      </div>
      {tooLow && <p className="text-xs text-destructive">Enter at least {money(minCents)}.</p>}
      {overLimit && <p className="text-xs text-destructive">That&apos;s over your limit of {money(viewer.registration?.limitCents)}.</p>}
      {!open && lot.status === "scheduled" && <p className="text-xs text-muted-foreground">You can bid once the lot opens.</p>}
      {confirmKey && (
        <div className="space-y-3 rounded-md border border-accent/50 bg-accent/5 p-3">
          <p className="text-sm">
            Confirm a maximum bid of <strong>{money(cents)}</strong>. We bid for you only as much as needed to keep you in the lead, up to this amount.
            Bids are binding under the conditions of sale.
          </p>
          <div className="flex gap-2">
            <Button className="flex-1 bg-accent text-accent-foreground hover:bg-accent/90" disabled={submitting} onClick={submit}>
              {submitting ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null} Confirm bid
            </Button>
            <Button variant="outline" disabled={submitting} onClick={() => setConfirmKey(null)}>Cancel</Button>
          </div>
        </div>
      )}
      {message && message.seq >= lot.seq && <Notice tone={message.tone}>{message.text}</Notice>}
    </div>
  )
}

export function WatchButton({ lotId, watching: initial, disabled }: { lotId: string; watching: boolean; disabled?: boolean }) {
  const [watching, setWatching] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  useEffect(() => setWatching(initial), [initial])
  return (
    <div className="flex-1">
      <Button
        variant="outline"
        className="w-full"
        aria-pressed={watching}
        disabled={pending || (disabled && !watching)}
        onClick={() =>
          start(async () => {
            setError(null)
            const r = await setWatchingAction(lotId, !watching)
            if (r.ok) setWatching(r.watching)
            else if (r.signIn) window.location.href = `${BASE}/login?next=${encodeURIComponent(`/auctions/${lotId}`)}`
            else setError(r.error)
          })
        }
      >
        <Heart className={`mr-2 h-4 w-4 ${watching ? "fill-accent text-accent" : ""}`} />
        {watching ? "Watching" : "Watch"}
      </Button>
      {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
    </div>
  )
}

function ConnectionDot({ connection, status }: { connection: Connection; status: LotLive["status"] }) {
  if (status === "closed" || status === "withdrawn") return null
  const label = connection === "live" ? "Live" : connection === "polling" ? "Updating every few seconds" : "Connecting…"
  return (
    <span className="flex items-center gap-1 text-xs text-primary-foreground/80" title={label}>
      <Radio className={`h-3 w-3 ${connection === "live" ? "text-green-400" : "text-amber-300"}`} /> {label}
    </span>
  )
}

export function LiveLotCard(props: LiveLotProps) {
  const { title, lotNumber, lot, viewer, connection, watchers, views, saleSlug } = props
  const canBid = viewer.signedIn && viewer.mfaEnabled && !viewer.isVendor && viewer.registration?.status === "approved"
  const active = lot.status === "open" || lot.status === "scheduled" || lot.status === "paused"
  return (
    <Card className="overflow-hidden">
      <div className="bg-primary p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <Badge className="bg-accent text-accent-foreground">
            <Gavel className="mr-1 h-3 w-3" /> Lot {lotNumber} · {lot.status === "open" ? "Bidding open" : lot.status === "scheduled" ? "Upcoming" : lot.status === "paused" ? "Paused" : lot.status === "withdrawn" ? "Withdrawn" : "Closed"}
          </Badge>
          <ConnectionDot connection={connection} status={lot.status} />
        </div>
        <h1 className="font-sora text-xl font-semibold text-primary-foreground">{title}</h1>
      </div>
      <CardContent className="p-6">
        <div className="space-y-5">
          <StatusBlock {...props} />
          <Separator />
          <div className="text-center">
            <p className="mb-1 text-sm text-muted-foreground">{lot.priceCents ? (lot.status === "closed" ? "Final bid" : "Current bid") : "Opening bid"}</p>
            <p className="text-4xl font-bold tabular-nums">{money(lot.priceCents ?? lot.minimumNextBidCents)}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {lot.bidCount} {lot.bidCount === 1 ? "bid" : "bids"}
              {lot.reserveMet === null ? " · No reserve" : lot.reserveMet ? " · Reserve met" : lot.priceCents ? " · Reserve not yet met" : ""}
            </p>
          </div>
          <YourPosition lot={lot} viewer={viewer} />
          {active && (canBid ? <BidForm lot={lot} viewer={viewer} onBidResult={props.onBidResult} idSuffix={props.idSuffix} /> : <Gate viewer={viewer} saleSlug={saleSlug} lotId={lot.lotId} />)}
          <div className="flex gap-2">
            <WatchButton lotId={lot.lotId} watching={viewer.watching} disabled={!active} />
          </div>
          <div className="flex items-center gap-4 text-sm text-muted-foreground">
            <span>{views} views</span>
            <span>{watchers} watching</span>
          </div>
          <div className="flex items-center gap-2 rounded-md bg-secondary p-3">
            <Shield className="h-5 w-5 text-accent" />
            <div className="text-sm">
              <p className="font-medium">Server-checked bidding</p>
              <p className="text-muted-foreground">Every bid is timed and recorded by HarnessBid, not your device.</p>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

export function MobileBidBar({ lot, viewer }: { lot: LotLive; viewer: LotViewer }) {
  const label =
    lot.status === "closed" ? (lot.outcome === "sold" ? "Sold" : "Passed in") : lot.status === "withdrawn" ? "Withdrawn" : viewer.youLead ? "You're leading" : lot.status === "open" ? "Bid now" : "View lot"
  return (
    <div className="fixed bottom-0 left-0 right-0 z-40 border-t border-border bg-card p-4 lg:hidden">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-muted-foreground">{lot.priceCents ? "Current bid" : "Opening bid"}</p>
          <p className="text-2xl font-bold tabular-nums">{money(lot.priceCents ?? lot.minimumNextBidCents)}</p>
        </div>
        <Button
          className="bg-accent px-6 text-accent-foreground hover:bg-accent/90"
          disabled={lot.status === "closed" || lot.status === "withdrawn"}
          onClick={() => document.getElementById("live-lot-mobile")?.scrollIntoView({ behavior: "smooth", block: "start" })}
        >
          {label}
        </Button>
      </div>
    </div>
  )
}

export function BidHistoryCard({ history, bidCount }: { history: BidHistoryEntry[]; bidCount: number }) {
  const first = useRef(history[0]?.seq)
  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-sora text-lg">Bid history</CardTitle>
      </CardHeader>
      <CardContent>
        {history.length === 0 ? (
          <div className="rounded-lg border border-border bg-secondary/50 p-5 text-center">
            <p className="font-medium">No bids yet</p>
            <p className="mt-1 text-sm text-muted-foreground">Bids appear here as they&apos;re placed, labelled by bidder number.</p>
          </div>
        ) : (
          <ol className="space-y-1">
            {history.map((b, i) => (
              <li
                key={b.seq}
                className={`flex items-center justify-between border-b border-border py-2 last:border-0 ${i === 0 && b.seq !== first.current ? "animate-in fade-in" : ""}`}
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10">
                    <Users className="h-4 w-4 text-primary" />
                  </div>
                  <div>
                    <p className="font-medium">{b.you ? "You" : b.paddle ? `Bidder ${b.paddle}` : "Bidder"}</p>
                    <p className="text-xs text-muted-foreground">
                      {new Intl.DateTimeFormat("en-AU", { timeZone: SALE_TZ, hour: "numeric", minute: "2-digit", second: "2-digit" }).format(b.at)}
                    </p>
                  </div>
                </div>
                <p className="font-semibold tabular-nums">{money(b.priceCents)}</p>
              </li>
            ))}
          </ol>
        )}
        {bidCount > history.length && history.length > 0 && (
          <p className="mt-3 text-xs text-muted-foreground">Showing price changes; {bidCount} bids in total, including automatic bids.</p>
        )}
      </CardContent>
    </Card>
  )
}
