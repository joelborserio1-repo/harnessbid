"use client"

import { useActionState } from "react"
import { approveRegistrationAction, rejectRegistrationAction, type ActionState } from "@/app/actions/registration"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import type { PendingRegistration } from "@/lib/registrations"

const aud = (cents: number) => `A$${(cents / 100).toLocaleString("en-AU")}`

export function RegistrationReview({ reg }: { reg: PendingRegistration }) {
  const [approveState, approve, approving] = useActionState<ActionState, FormData>(approveRegistrationAction, undefined)
  const [rejectState, reject, rejecting] = useActionState<ActionState, FormData>(rejectRegistrationAction, undefined)
  const done = approveState?.ok || rejectState?.ok
  return (
    <Card className={done ? "opacity-60" : undefined}>
      <CardContent className="grid gap-4 p-5 lg:grid-cols-[1fr_auto]">
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold">{reg.name}</p>
            <span className="text-muted-foreground">{reg.email}</span>
            {!reg.emailVerified && <Badge variant="outline">email not confirmed</Badge>}
            {reg.mfa ? <Badge className="bg-green-100 text-green-900">2FA on</Badge> : <Badge className="bg-red-100 text-red-900">no 2FA</Badge>}
            <Badge variant="outline">KYC: {reg.kycStatus.replace("_", " ")}</Badge>
            {reg.priorApprovals > 0 && <Badge variant="outline">approved in {reg.priorApprovals} earlier sale(s)</Badge>}
          </div>
          <p>
            <span className="text-muted-foreground">Sale:</span> {reg.saleName} · <span className="text-muted-foreground">Requested limit:</span>{" "}
            <strong>{aud(reg.requestedLimitCents)}</strong>
          </p>
          <p>
            <span className="text-muted-foreground">Declared connections:</span>{" "}
            {reg.connectedVendors.length ? <strong className="text-amber-800">{reg.connectedVendors.join(", ")}</strong> : "none"}
            {reg.connectionNotes && <span className="block text-muted-foreground">“{reg.connectionNotes}”</span>}
          </p>
          {(approveState?.error || rejectState?.error) && <p className="text-destructive">{approveState?.error ?? rejectState?.error}</p>}
          {done && <p className="font-medium text-green-700">{done}</p>}
        </div>
        {!done && (
          <div className="flex flex-col gap-3 lg:w-80">
            <form action={approve} className="flex gap-2">
              <input type="hidden" name="id" value={reg.id} />
              <Input name="limit" defaultValue={String(reg.requestedLimitCents / 100)} aria-label="Approved limit in dollars" inputMode="numeric" />
              <Button type="submit" disabled={approving} className="bg-accent text-accent-foreground hover:bg-accent/90">Approve</Button>
            </form>
            <form action={reject} className="flex gap-2">
              <input type="hidden" name="id" value={reg.id} />
              <Input name="note" placeholder="Reason for rejecting" aria-label="Reason" />
              <Button type="submit" variant="outline" disabled={rejecting}>Reject</Button>
            </form>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
