"use client"

import { useActionState, useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Pause, Play, RefreshCw, TimerReset } from "lucide-react"
import { announceAction, decideApprovalAction, lotControlAction, requestVoidAction, saleControlAction } from "@/app/actions/control-room"
import type { ActionState } from "@/app/actions/registration"
import { ActionMessage, selectClass } from "@/components/forms"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

/** Re-renders the page from the server every few seconds while switched on. */
export function AutoRefresh({ serverNow, everyMs = 3000 }: { serverNow: number; everyMs?: number }) {
  const router = useRouter()
  const [on, setOn] = useState(true)
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => router.refresh(), everyMs)
    return () => clearInterval(t)
  }, [on, everyMs, router])
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <RefreshCw className={`h-3.5 w-3.5 ${on ? "animate-spin [animation-duration:3s]" : ""}`} />
      <span suppressHydrationWarning>Server time {new Date(serverNow).toLocaleTimeString("en-AU", { timeZone: "Australia/Sydney" })}</span>
      <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => setOn((v) => !v)}>
        {on ? "Pause updates" : "Resume updates"}
      </Button>
    </div>
  )
}

/** Time left to a close, corrected by the server clock the page was rendered with. */
export function Countdown({ closesAt, serverNow, pausedAt }: { closesAt: number; serverNow: number; pausedAt: number | null }) {
  const paused = pausedAt !== null
  const [offset] = useState(() => (typeof window === "undefined" ? 0 : serverNow - Date.now()))
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now() + offset)
    const t = setInterval(() => setNow(Date.now() + offset), 1000)
    return () => clearInterval(t)
  }, [offset])
  if (now === null) return <span className="tabular-nums">–</span>
  // While paused the clock is frozen at the pause; resuming adds the paused time to the close.
  const left = Math.max(0, closesAt - (pausedAt ?? now))
  const h = Math.floor(left / 3_600_000)
  const m = Math.floor((left % 3_600_000) / 60_000)
  const s = Math.floor((left % 60_000) / 1000)
  const text = h ? `${h}h ${m}m` : `${m}:${String(s).padStart(2, "0")}`
  return <span className={`tabular-nums ${!paused && left < 60_000 ? "font-semibold text-destructive" : ""}`}>{paused ? `${text} (frozen)` : text}</span>
}

function useAction(action: (prev: ActionState, form: FormData) => Promise<ActionState>) {
  return useActionState<ActionState, FormData>(action, undefined)
}

export function LotControls({ saleId, lotId, status }: { saleId: string; lotId: string; status: string }) {
  const [state, action, pending] = useAction(lotControlAction)
  const live = status === "open" || status === "paused"
  if (!live) return null
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="saleId" value={saleId} />
      <input type="hidden" name="lotId" value={lotId} />
      <Input name="reason" placeholder="Reason (goes in the audit log)" required minLength={5} className="h-8 text-sm" />
      <div className="flex flex-wrap items-center gap-2">
        {status === "open" ? (
          <Button type="submit" name="op" value="pause" size="sm" variant="outline" disabled={pending}>
            <Pause className="mr-1 h-3.5 w-3.5" /> Pause
          </Button>
        ) : (
          <Button type="submit" name="op" value="resume" size="sm" variant="outline" disabled={pending}>
            <Play className="mr-1 h-3.5 w-3.5" /> Resume
          </Button>
        )}
        <select name="minutes" defaultValue="2" className={`${selectClass} h-8 w-24`} aria-label="Minutes to extend by">
          {[1, 2, 5, 10, 15, 30, 60].map((m) => (
            <option key={m} value={m}>
              +{m} min
            </option>
          ))}
        </select>
        <Button type="submit" name="op" value="extend" size="sm" variant="outline" disabled={pending}>
          <TimerReset className="mr-1 h-3.5 w-3.5" /> Extend close
        </Button>
      </div>
      <ActionMessage state={state} />
    </form>
  )
}

export function SaleControls({ saleId }: { saleId: string }) {
  const [state, action, pending] = useAction(saleControlAction)
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="saleId" value={saleId} />
      <Input name="reason" placeholder="Reason, e.g. 'Video feed down at the venue'" required minLength={5} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="op" value="pause_all" variant="destructive" disabled={pending}>
          <Pause className="mr-1 h-4 w-4" /> Pause every open lot
        </Button>
        <Button type="submit" name="op" value="resume_all" variant="outline" disabled={pending}>
          <Play className="mr-1 h-4 w-4" /> Resume staff-paused lots
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Resuming moves each close later by the time it was paused. Lots the platform watchdog paused resume by themselves once its checks pass.
      </p>
      <ActionMessage state={state} />
    </form>
  )
}

export function AnnounceForm({ saleId }: { saleId: string }) {
  const [state, action, pending] = useAction(announceAction)
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="saleId" value={saleId} />
      <Textarea name="body" maxLength={280} required placeholder="e.g. Lot 3 is paused while we check the vet report. Bidding resumes shortly." className="min-h-16" />
      <Button type="submit" disabled={pending} className="bg-accent text-accent-foreground hover:bg-accent/90">
        Send to all bidders
      </Button>
      <p className="text-xs text-muted-foreground">Shown as a banner on every unfinished lot&apos;s live screen, and as an in-app notification to approved bidders (no email).</p>
      <ActionMessage state={state} />
    </form>
  )
}

/** Retract one bid, or void the whole lot: both need a second admin to approve. */
export function VoidRequest({ saleId, lotId, kind, bidSeq, label }: { saleId: string; lotId: string; kind: "void_bid" | "void_lot"; bidSeq?: number; label: string }) {
  const [state, action, pending] = useAction(requestVoidAction)
  return (
    <details className="group">
      <summary className="cursor-pointer select-none text-xs font-medium text-destructive hover:underline">{label}</summary>
      <form action={action} className="mt-2 space-y-2">
        <input type="hidden" name="saleId" value={saleId} />
        <input type="hidden" name="lotId" value={lotId} />
        <input type="hidden" name="kind" value={kind} />
        {bidSeq !== undefined && <input type="hidden" name="bidSeq" value={bidSeq} />}
        <Input name="reason" required minLength={5} placeholder="Reason for the second approver" className="h-8 text-sm" />
        <Button type="submit" size="sm" variant="destructive" disabled={pending}>
          Request {kind === "void_bid" ? "retraction" : "void"}
        </Button>
        <ActionMessage state={state} />
      </form>
    </details>
  )
}

export function ApprovalActions({ saleId, approvalId, mine }: { saleId: string; approvalId: string; mine: boolean }) {
  const [state, action, pending] = useAction(decideApprovalAction)
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="saleId" value={saleId} />
      <input type="hidden" name="approvalId" value={approvalId} />
      {mine ? (
        <>
          <p className="text-xs text-muted-foreground">Waiting for a different admin to approve.</p>
          <Button type="submit" name="op" value="cancel" size="sm" variant="outline" disabled={pending}>
            Cancel request
          </Button>
        </>
      ) : (
        <>
          <Input name="note" placeholder="Note (needed to reject)" className="h-8 text-sm" />
          <div className="flex gap-2">
            <Button type="submit" name="op" value="approve" size="sm" variant="destructive" disabled={pending}>
              Approve and run
            </Button>
            <Button type="submit" name="op" value="reject" size="sm" variant="outline" disabled={pending}>
              Reject
            </Button>
          </div>
        </>
      )}
      <ActionMessage state={state} />
    </form>
  )
}
