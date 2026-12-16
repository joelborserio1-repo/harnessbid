"use client"

import { useActionState, useState } from "react"
import { buyNowAction, makeOfferAction, respondAction, saveListingAction, withdrawListingAction } from "@/app/actions/private-treaty"
import type { ActionState } from "@/app/actions/registration"
import { ActionMessage, Field, selectClass } from "@/components/forms"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import type { OfferView } from "@/lib/private-treaty"

const aud = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? "–" : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 }).format(cents / 100)
const dollars = (cents: number | null | undefined) => (cents ? String(cents / 100) : "")
const when = (d: Date | string) =>
  new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(d))

function TtlSelect() {
  return (
    <select name="ttl" defaultValue="48" className={`${selectClass} w-40`} aria-label="Offer open for">
      <option value="24">Open for 24 hours</option>
      <option value="48">Open for 48 hours</option>
      <option value="72">Open for 72 hours</option>
    </select>
  )
}

/** Vendor: list a published horse on Buy now, or change its terms. */
export function ListingTermsForm({ horseId, listing }: { horseId: string; listing: { id: string; buyNowCents: number | null; acceptsOffers: boolean; minOfferCents: number | null } | null }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(saveListingAction, undefined)
  const [offers, setOffers] = useState(listing?.acceptsOffers ?? true)
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="horseId" value={horseId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Buy-now price (A$)" htmlFor="buyNow" hint="Leave empty to take offers only.">
          <Input id="buyNow" name="buyNow" inputMode="numeric" defaultValue={dollars(listing?.buyNowCents)} placeholder="e.g. 25000" />
        </Field>
        <Field label="Minimum offer (A$)" htmlFor="minOffer" hint="Optional. Offers below this are refused.">
          <Input id="minOffer" name="minOffer" inputMode="numeric" defaultValue={dollars(listing?.minOfferCents)} placeholder="e.g. 15000" disabled={!offers} />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="acceptsOffers" checked={offers} onChange={(e) => setOffers(e.target.checked)} className="h-4 w-4" />
        Accept offers (you can accept, decline or counter each one)
      </label>
      <Button type="submit" disabled={pending} className="bg-accent text-accent-foreground hover:bg-accent/90">
        {listing ? "Save terms" : "List on Buy now"}
      </Button>
      <ActionMessage state={state} />
    </form>
  )
}

export function WithdrawListingButton({ horseId, listingId }: { horseId: string; listingId: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(withdrawListingAction, undefined)
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="horseId" value={horseId} />
      <input type="hidden" name="listingId" value={listingId} />
      <Button type="submit" variant="outline" disabled={pending}>Withdraw from Buy now</Button>
      <ActionMessage state={state} />
    </form>
  )
}

/** Buyer: two-step buy now so a stray tap doesn't commit anyone. */
export function BuyNowButton({ listingId, priceCents, disabled }: { listingId: string; priceCents: number; disabled?: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(buyNowAction, undefined)
  const [confirming, setConfirming] = useState(false)
  if (state?.ok) return <ActionMessage state={state} />
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="listingId" value={listingId} />
      <input type="hidden" name="priceCents" value={priceCents} />
      {!confirming ? (
        <Button type="button" size="lg" className="w-full bg-accent text-accent-foreground hover:bg-accent/90" disabled={disabled} onClick={() => setConfirming(true)}>
          Buy now for {aud(priceCents)}
        </Button>
      ) : (
        <div className="space-y-2 rounded-md border border-accent/50 bg-accent/10 p-3 text-sm">
          <p>
            This is a binding agreement to buy at <strong>{aud(priceCents)}</strong>. You&apos;ll arrange payment and the HarnessWeb transfer directly with the vendor.
          </p>
          <div className="flex gap-2">
            <Button type="submit" disabled={pending} className="bg-accent text-accent-foreground hover:bg-accent/90">Confirm purchase</Button>
            <Button type="button" variant="outline" onClick={() => setConfirming(false)}>Cancel</Button>
          </div>
        </div>
      )}
      <ActionMessage state={state} />
    </form>
  )
}

export function OfferForm({ listingId, minOfferCents, buyNowCents, counter }: { listingId: string; minOfferCents: number | null; buyNowCents: number | null; counter?: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(makeOfferAction, undefined)
  const hint = [minOfferCents ? `Minimum ${aud(minOfferCents)}` : null, buyNowCents ? `below the buy-now price of ${aud(buyNowCents)}` : null].filter(Boolean).join(", ")
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="listingId" value={listingId} />
      <Field label={counter ? "Your counter-offer (A$)" : "Your offer (A$)"} htmlFor="amount" hint={hint || undefined}>
        <Input id="amount" name="amount" inputMode="numeric" required placeholder="e.g. 20000" />
      </Field>
      <Textarea name="message" maxLength={500} placeholder="Message to the vendor (optional)" className="min-h-16" />
      <div className="flex flex-wrap items-center gap-2">
        <TtlSelect />
        <Button type="submit" disabled={pending} variant="outline">{counter ? "Send counter-offer" : "Make offer"}</Button>
      </div>
      <p className="text-xs text-muted-foreground">If the vendor accepts, you&apos;ve agreed to buy at that price.</p>
      <ActionMessage state={state} />
    </form>
  )
}

/** Accept / decline / counter for the side an open proposal is waiting on; withdraw for its author. */
export function OfferResponse({ offer, listingId, horseId, role }: { offer: OfferView; listingId: string; horseId?: string; role: "buyer" | "seller" }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(respondAction, undefined)
  const [mode, setMode] = useState<"idle" | "counter" | "decline">("idle")
  if (offer.status !== "pending") return null
  const mine = offer.fromParty === role
  if (state?.ok) return <ActionMessage state={state} />
  return (
    <form action={action} className="mt-2 space-y-2">
      <input type="hidden" name="offerId" value={offer.id} />
      <input type="hidden" name="listingId" value={listingId} />
      {horseId && <input type="hidden" name="horseId" value={horseId} />}
      {mine ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          Waiting for {role === "buyer" ? "the vendor" : "the buyer"} until {when(offer.expiresAt)}.
          <Button type="submit" name="op" value="withdraw" size="sm" variant="ghost" disabled={pending}>Withdraw</Button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" name="op" value="accept" size="sm" disabled={pending} className="bg-accent text-accent-foreground hover:bg-accent/90">
              Accept {aud(offer.amountCents)}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setMode(mode === "counter" ? "idle" : "counter")}>Counter</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setMode(mode === "decline" ? "idle" : "decline")}>Decline</Button>
          </div>
          {mode === "counter" && (
            <div className="flex flex-wrap items-center gap-2">
              <Input name="amount" inputMode="numeric" placeholder="Counter amount (A$)" className="h-8 w-44" required />
              <Input name="note" placeholder="Message (optional)" className="h-8 w-56" />
              <TtlSelect />
              <Button type="submit" name="op" value="counter" size="sm" variant="outline" disabled={pending}>Send counter</Button>
            </div>
          )}
          {mode === "decline" && (
            <div className="flex flex-wrap items-center gap-2">
              <Input name="note" placeholder="Reason (optional)" className="h-8 w-64" />
              <Button type="submit" name="op" value="decline" size="sm" variant="outline" disabled={pending}>Decline offer</Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">Accepting agrees the sale at this price. Open until {when(offer.expiresAt)}.</p>
        </>
      )}
      <ActionMessage state={state} />
    </form>
  )
}

const STATUS: Record<string, string> = {
  pending: "open",
  accepted: "accepted",
  declined: "declined",
  countered: "countered",
  withdrawn: "withdrawn",
  expired: "expired",
  closed: "closed",
}

/** A conversation, oldest first, with actions on the open proposal. */
export function OfferThread({ offers, listingId, horseId, role }: { offers: OfferView[]; listingId: string; horseId?: string; role: "buyer" | "seller" }) {
  return (
    <ol className="space-y-2">
      {offers.map((o) => {
        const who = o.fromParty === "buyer" ? (role === "buyer" ? "You" : o.buyerName) : role === "seller" ? "You" : "Vendor"
        return (
          <li key={o.id} className="rounded-md border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{who}</span>
              <span className="text-muted-foreground">{o.kind === "buy_now" ? "bought now at" : o.kind === "counter" ? "countered with" : "offered"}</span>
              <span className="font-semibold tabular-nums">{aud(o.amountCents)}</span>
              <Badge variant={o.status === "pending" ? "default" : "outline"}>{STATUS[o.status] ?? o.status}</Badge>
              <span className="ml-auto text-xs text-muted-foreground">{when(o.createdAt)}</span>
            </div>
            {o.message && <p className="mt-1 text-muted-foreground">“{o.message}”</p>}
            {o.responseNote && <p className="mt-1 text-xs text-muted-foreground">{o.responseNote}</p>}
            <OfferResponse offer={o} listingId={listingId} horseId={horseId} role={role} />
          </li>
        )
      })}
    </ol>
  )
}
