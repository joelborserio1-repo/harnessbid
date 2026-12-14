"use client"

import { useActionState } from "react"
import { createHorseAction, updateHorseAction } from "@/app/actions/listings"
import type { ActionState } from "@/app/actions/registration"
import { ActionMessage, Field, selectClass } from "@/components/forms"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import type { VendorHorse } from "@/lib/listings"

export function HorseForm({ horse, readOnly }: { horse?: VendorHorse; readOnly?: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(horse ? updateHorseAction : createHorseAction, undefined)
  const year = new Date().getFullYear()
  return (
    <form action={action} className="space-y-5">
      {horse && <input type="hidden" name="horseId" value={horse.id} />}
      <fieldset disabled={readOnly || pending} className="grid gap-4 sm:grid-cols-2">
        <Field label="Horse's racing name" htmlFor="name" className="sm:col-span-2">
          <Input id="name" name="name" defaultValue={horse?.name} required />
        </Field>
        <Field label="Sex" htmlFor="sex">
          <select id="sex" name="sex" className={selectClass} defaultValue={horse?.sex ?? ""} required>
            <option value="" disabled>Choose…</option>
            <option value="colt">Colt</option>
            <option value="filly">Filly</option>
            <option value="gelding">Gelding</option>
            <option value="mare">Mare</option>
            <option value="stallion">Stallion</option>
          </select>
        </Field>
        <Field label="Year foaled" htmlFor="foaledYear">
          <Input id="foaledYear" name="foaledYear" inputMode="numeric" min={1995} max={year} defaultValue={horse?.foaledYear ?? ""} />
        </Field>
        <Field label="Type" htmlFor="category">
          <select id="category" name="category" className={selectClass} defaultValue={horse?.categorySlug ?? "racehorses"}>
            <option value="racehorses">Racehorse</option>
            <option value="broodmares">Broodmare</option>
            <option value="yearlings">Yearling or weanling</option>
            <option value="stallions">Stallion</option>
          </select>
        </Field>
        <Field label="Colour" htmlFor="colour">
          <Input id="colour" name="colour" defaultValue={horse?.colour ?? ""} placeholder="Bay, brown, black…" />
        </Field>
        <Field label="Sire" htmlFor="sire">
          <Input id="sire" name="sire" defaultValue={horse?.sire ?? ""} />
        </Field>
        <Field label="Dam" htmlFor="dam">
          <Input id="dam" name="dam" defaultValue={horse?.dam ?? ""} />
        </Field>
        <Field label="Dam's sire" htmlFor="damSire">
          <Input id="damSire" name="damSire" defaultValue={horse?.damSire ?? ""} />
        </Field>
        <Field label="Microchip number" htmlFor="microchip" hint="Shown only to HarnessBid, used to confirm identity.">
          <Input id="microchip" name="microchip" defaultValue={horse?.microchip ?? ""} />
        </Field>
        <Field label="Best mile rate" htmlFor="bestMile">
          <Input id="bestMile" name="bestMile" defaultValue={horse?.bestMile ?? ""} placeholder="e.g. 1:52.8" />
        </Field>
        <Field label="Where is the horse?" htmlFor="locationText">
          <Input id="locationText" name="locationText" defaultValue={horse?.locationText ?? ""} placeholder="e.g. Bathurst, NSW" />
        </Field>
        <Field label="Race record" htmlFor="raceRecord" className="sm:col-span-2" hint="Starts, wins, places and stakes, e.g. 24: 6-5-3, $48,210">
          <Input id="raceRecord" name="raceRecord" defaultValue={horse?.raceRecord ?? ""} />
        </Field>
        <Field label="Description" htmlFor="description" className="sm:col-span-2" hint="Temperament, training, soundness, why you're selling. Be accurate: buyers rely on it.">
          <Textarea id="description" name="description" defaultValue={horse?.description ?? ""} className="min-h-32" />
        </Field>
      </fieldset>
      <p className="text-xs text-muted-foreground">Pedigree and race records will fill in automatically once HarnessBid&apos;s racing data licence is in place.</p>
      <ActionMessage state={state} />
      {!readOnly && (
        <Button type="submit" disabled={pending} className="bg-accent text-accent-foreground hover:bg-accent/90">
          {pending ? "Saving…" : horse ? "Save details" : "Continue to photos"}
        </Button>
      )}
    </form>
  )
}
