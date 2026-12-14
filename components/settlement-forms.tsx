"use client"

import { useActionState, useState } from "react"
import {
  buyerPaidAction,
  savePaymentDetailsAction,
  vendorConfirmAction,
  vendorDefaultAction,
} from "@/app/actions/settlements"
import { ActionMessage } from "@/components/forms"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"

export function BuyerPaidForm({ lotId }: { lotId: string }) {
  const [state, action, pending] = useActionState(buyerPaidAction, undefined)
  const [sure, setSure] = useState(false)
  if (state?.ok) return <ActionMessage state={state} />
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="lotId" value={lotId} />
      {sure ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={pending}>Yes, I've paid</Button>
          <Button type="button" variant="outline" onClick={() => setSure(false)}>Cancel</Button>
          <span className="text-sm text-muted-foreground">Only confirm once the transfer has left your bank.</span>
        </div>
      ) : (
        <Button type="button" onClick={() => setSure(true)}>I've paid the vendor</Button>
      )}
      <ActionMessage state={state} />
    </form>
  )
}

export function VendorConfirmForm({ lotId }: { lotId: string }) {
  const [state, action, pending] = useActionState(vendorConfirmAction, undefined)
  const [sure, setSure] = useState(false)
  if (state?.ok) return <ActionMessage state={state} />
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="lotId" value={lotId} />
      {sure ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={pending}>Yes, the money is in my account</Button>
          <Button type="button" variant="outline" onClick={() => setSure(false)}>Cancel</Button>
        </div>
      ) : (
        <Button type="button" onClick={() => setSure(true)}>Payment received</Button>
      )}
      <ActionMessage state={state} />
    </form>
  )
}

export function VendorDefaultForm({ lotId }: { lotId: string }) {
  const [state, action, pending] = useActionState(vendorDefaultAction, undefined)
  const [open, setOpen] = useState(false)
  if (state?.ok) return <ActionMessage state={state} />
  if (!open) {
    return (
      <Button type="button" variant="outline" className="border-destructive/40 text-destructive hover:bg-destructive/5" onClick={() => setOpen(true)}>
        Report non-payment
      </Button>
    )
  }
  return (
    <form action={action} className="space-y-3 rounded-md border border-destructive/30 bg-destructive/5 p-4">
      <input type="hidden" name="lotId" value={lotId} />
      <Label htmlFor={`note-${lotId}`}>What happened?</Label>
      <Textarea id={`note-${lotId}`} name="note" required minLength={5} placeholder="For example: no payment received; I called the buyer on Tuesday." />
      <p className="text-sm text-muted-foreground">The buyer's bidding will be suspended on every HarnessBid sale and our team will review it.</p>
      <div className="flex gap-2">
        <Button type="submit" variant="destructive" disabled={pending}>Report non-payment</Button>
        <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
      <ActionMessage state={state} />
    </form>
  )
}

export function PaymentDetailsForm({ hasDetails }: { hasDetails: boolean }) {
  const [state, action, pending] = useActionState(savePaymentDetailsAction, undefined)
  return (
    <form action={action} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="accountName">Account name</Label>
        <Input id="accountName" name="accountName" required autoComplete="off" placeholder="As your bank shows it" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="bsb">BSB</Label>
          <Input id="bsb" name="bsb" required inputMode="numeric" autoComplete="off" placeholder="062-000" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="accountNumber">Account number</Label>
          <Input id="accountNumber" name="accountNumber" required inputMode="numeric" autoComplete="off" />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="payid">PayID (optional)</Label>
        <Input id="payid" name="payid" autoComplete="off" placeholder="Email, mobile or ABN registered as a PayID" />
      </div>
      {hasDetails && (
        <p className="text-sm text-muted-foreground">
          To protect your buyers, a change takes effect 48 hours after you save it. We'll email you, so you can cancel it if it wasn't you.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>{hasDetails ? "Change details" : "Save details"}</Button>
        <ActionMessage state={state} />
      </div>
    </form>
  )
}
