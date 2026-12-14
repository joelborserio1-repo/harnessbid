"use client"

import { useActionState } from "react"
import { createSellerAction } from "@/app/actions/listings"
import type { ActionState } from "@/app/actions/registration"
import { ActionMessage, Field, selectClass } from "@/components/forms"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

export function SellerSetupForm() {
  const [state, action, pending] = useActionState<ActionState, FormData>(createSellerAction, undefined)
  return (
    <form action={action} className="space-y-4">
      <Field label="Name buyers will see" htmlFor="displayName" hint="Your stud, stable or your own name.">
        <Input id="displayName" name="displayName" required minLength={2} />
      </Field>
      <Field label="You are a…" htmlFor="accountType">
        <select id="accountType" name="accountType" className={selectClass} defaultValue="individual">
          <option value="individual">Owner or breeder</option>
          <option value="trainer">Trainer</option>
          <option value="stud">Stud</option>
          <option value="enterprise">Business or dispersal</option>
        </select>
      </Field>
      <Field label="Where are your horses?" htmlFor="locationText">
        <Input id="locationText" name="locationText" placeholder="e.g. Menangle, NSW" />
      </Field>
      <Field label="About you (optional)" htmlFor="bio">
        <Textarea id="bio" name="bio" className="min-h-20" />
      </Field>
      <ActionMessage state={state} />
      <Button type="submit" disabled={pending} className="bg-accent text-accent-foreground hover:bg-accent/90">
        {pending ? "Saving…" : "Continue"}
      </Button>
    </form>
  )
}
