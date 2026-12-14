"use client"

import { useActionState } from "react"
import { submitHorseAction, withdrawLotAction } from "@/app/actions/listings"
import type { ActionState } from "@/app/actions/registration"
import { ActionMessage } from "@/components/forms"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

export function SubmitListing({ horseId }: { horseId: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(submitHorseAction, undefined)
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="horseId" value={horseId} />
      <ActionMessage state={state} />
      {!state?.ok && (
        <Button type="submit" disabled={pending} className="bg-accent text-accent-foreground hover:bg-accent/90">
          {pending ? "Submitting…" : "Submit for review"}
        </Button>
      )}
    </form>
  )
}

export function WithdrawLot({ lotId }: { lotId: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(withdrawLotAction, undefined)
  if (state?.ok) return <ActionMessage state={state} />
  return (
    <form action={action} className="flex flex-col gap-2 sm:flex-row">
      <input type="hidden" name="lotId" value={lotId} />
      <Input name="reason" placeholder="Reason for withdrawing" required />
      <Button type="submit" variant="outline" disabled={pending}>Withdraw from sale</Button>
      <ActionMessage state={state} />
    </form>
  )
}
