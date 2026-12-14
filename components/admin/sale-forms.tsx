"use client"

import { useActionState } from "react"
import { addLotAction, createSaleAction, lotPricesAction, publishSaleAction, updateSaleAction } from "@/app/actions/sales"
import type { ActionState } from "@/app/actions/registration"
import { ActionMessage, Field, selectClass } from "@/components/forms"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

export interface SaleFormValues {
  id?: string
  name?: string
  description?: string | null
  opensAt?: string
  firstCloseAt?: string
  closeGapMinutes?: number
  softCloseMinutes?: number
  conditions?: string | null
}

const DEFAULT_CONDITIONS = `1. Every lot is offered under these conditions and the HarnessBid terms. The highest bid accepted by the auction system when the lot closes is the buyer, subject to any reserve.
2. Bids are binding. A bid placed in the last two minutes extends that lot's close by two minutes.
3. The buyer pays a deposit of 10% (minimum A$500) within 24 hours and the balance within 7 days of the sale.
4. Risk passes to the buyer at the fall of the hammer; ownership transfers when cleared funds are received.
5. Vendors warrant they own the horse and that the information supplied is accurate.`

export function SaleDetailsForm({ sale, disabled }: { sale?: SaleFormValues; disabled?: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(sale?.id ? updateSaleAction : createSaleAction, undefined)
  return (
    <form action={action} className="space-y-4">
      {sale?.id && <input type="hidden" name="saleId" value={sale.id} />}
      <fieldset disabled={disabled || pending} className="grid gap-4 sm:grid-cols-2">
        <Field label="Sale name" htmlFor="name" className="sm:col-span-2">
          <Input id="name" name="name" defaultValue={sale?.name} required placeholder="e.g. Autumn Racehorse Sale 2027" />
        </Field>
        <Field label="Bidding opens (Sydney time)" htmlFor="opensAt">
          <Input id="opensAt" name="opensAt" type="datetime-local" defaultValue={sale?.opensAt} required />
        </Field>
        <Field label="First lot closes (Sydney time)" htmlFor="firstCloseAt">
          <Input id="firstCloseAt" name="firstCloseAt" type="datetime-local" defaultValue={sale?.firstCloseAt} required />
        </Field>
        <Field label="Minutes between lot closes" htmlFor="closeGapMinutes" hint="Lots close one after another, this far apart.">
          <Input id="closeGapMinutes" name="closeGapMinutes" type="number" min={0} max={60} step={0.5} defaultValue={sale?.closeGapMinutes ?? 2} />
        </Field>
        <Field label="Soft close window (minutes)" htmlFor="softCloseMinutes" hint="A bid in this window extends the lot by the same amount.">
          <Input id="softCloseMinutes" name="softCloseMinutes" type="number" min={0} max={30} step={0.5} defaultValue={sale?.softCloseMinutes ?? 2} />
        </Field>
        <Field label="Description" htmlFor="description" className="sm:col-span-2">
          <Textarea id="description" name="description" defaultValue={sale?.description ?? ""} className="min-h-20" />
        </Field>
        <Field label="Conditions of sale" htmlFor="conditions" className="sm:col-span-2" hint="Draft wording: replace with the version from your legal adviser before a public sale.">
          <Textarea id="conditions" name="conditions" defaultValue={sale?.conditions ?? DEFAULT_CONDITIONS} className="min-h-40 font-mono text-xs" />
        </Field>
      </fieldset>
      <ActionMessage state={state} />
      {!disabled && (
        <Button type="submit" disabled={pending} className="bg-accent text-accent-foreground hover:bg-accent/90">
          {sale?.id ? "Save details" : "Create sale"}
        </Button>
      )}
    </form>
  )
}

export function AddLotForm({ saleId, horses }: { saleId: string; horses: Array<{ id: string; name: string; seller: string }> }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(addLotAction, undefined)
  if (horses.length === 0) return <p className="text-sm text-muted-foreground">No approved horses are waiting for a sale.</p>
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
      <input type="hidden" name="saleId" value={saleId} />
      <Field label="Horse" htmlFor="horseId">
        <select id="horseId" name="horseId" className={selectClass} required>
          {horses.map((h) => <option key={h.id} value={h.id}>{h.name} ({h.seller})</option>)}
        </select>
      </Field>
      <Field label="Opening bid (A$)" htmlFor="start">
        <Input id="start" name="start" inputMode="numeric" required defaultValue="1000" />
      </Field>
      <Field label="Reserve (A$, optional)" htmlFor="reserve">
        <Input id="reserve" name="reserve" inputMode="numeric" />
      </Field>
      <Button type="submit" disabled={pending}>Add lot</Button>
      <div className="sm:col-span-4"><ActionMessage state={state} /></div>
    </form>
  )
}

export function LotPricesForm({ saleId, lotId, startCents, reserveCents }: { saleId: string; lotId: string; startCents: number; reserveCents: number | null }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(lotPricesAction, undefined)
  return (
    <form action={action} className="flex items-center gap-1">
      <input type="hidden" name="saleId" value={saleId} />
      <input type="hidden" name="lotId" value={lotId} />
      <Input name="start" defaultValue={startCents / 100} className="h-8 w-24" aria-label="Opening bid" />
      <Input name="reserve" defaultValue={reserveCents ? reserveCents / 100 : ""} placeholder="no reserve" className="h-8 w-28" aria-label="Reserve" />
      <Button type="submit" size="sm" variant="ghost" disabled={pending}>Save</Button>
      {state?.error && <span className="text-xs text-destructive">{state.error}</span>}
    </form>
  )
}

export function PublishSaleForm({ saleId, lotCount }: { saleId: string; lotCount: number }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(publishSaleAction, undefined)
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="saleId" value={saleId} />
      <p className="text-sm text-muted-foreground">
        Publishing fixes the close time of each of the {lotCount} lots, makes the catalogue public and lets bidders register. Lot order, prices and times can&apos;t be
        changed afterwards.
      </p>
      <ActionMessage state={state} />
      {!state?.ok && (
        <Button type="submit" disabled={pending || lotCount === 0} className="bg-accent text-accent-foreground hover:bg-accent/90">
          {pending ? "Publishing…" : "Publish sale"}
        </Button>
      )}
    </form>
  )
}
