"use client"

import { useActionState } from "react"
import { registerForSale, type ActionState } from "@/app/actions/registration"
import { FormError } from "@/components/auth/auth-shell"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"

export function RegistrationForm({
  sale,
  vendors,
}: {
  sale: { id: string; slug: string; name: string; conditions: string | null }
  vendors: Array<{ userId: string; name: string }>
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(registerForSale, undefined)
  return (
    <form action={action} className="space-y-6">
      <input type="hidden" name="saleId" value={sale.id} />
      <input type="hidden" name="saleSlug" value={sale.slug} />

      <div className="space-y-2">
        <Label htmlFor="limit">How much might you spend in this sale? (A$)</Label>
        <Input id="limit" name="limit" inputMode="numeric" placeholder="50,000" required />
        <p className="text-xs text-muted-foreground">
          This is your total bidding limit across all lots. HarnessBid confirms it before you can bid; you can ask to raise it later.
        </p>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Are you connected to any vendor in this sale?</legend>
        <p className="text-xs text-muted-foreground">
          Tick any vendor you&apos;re related to, work for, train for, or share ownership with. You won&apos;t be able to bid on their horses. Bidding on a connected
          vendor&apos;s lot without declaring it breaches the conditions of sale.
        </p>
        {vendors.length === 0 ? (
          <p className="text-sm text-muted-foreground">No vendors have entered horses yet.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {vendors.map((v) => (
              <label key={v.userId} className="flex items-center gap-2 rounded-md border p-2 text-sm">
                <input type="checkbox" name="connected" value={v.userId} className="h-4 w-4 accent-[var(--color-primary)]" />
                {v.name}
              </label>
            ))}
          </div>
        )}
        <Textarea name="notes" placeholder="Anything else we should know about connections (optional)" className="min-h-20" />
      </fieldset>

      <div className="rounded-md border bg-secondary/40 p-4 text-sm">
        <p className="font-medium">Conditions of sale</p>
        <p className="mt-2 max-h-40 overflow-auto whitespace-pre-line text-muted-foreground">
          {sale.conditions?.trim() || "The conditions of sale for this sale will be published before it opens."}
        </p>
        <label className="mt-3 flex items-start gap-2">
          <input type="checkbox" name="accept" required className="mt-0.5 h-4 w-4" />
          <span>I have read and accept the conditions of sale, and I understand that winning bids are binding.</span>
        </label>
      </div>

      <p className="text-xs text-muted-foreground">
        Identity checks and card holds will be added before public launch. For now HarnessBid staff review each registration by hand.
      </p>

      <FormError message={state?.error} />
      <Button type="submit" disabled={pending} className="w-full bg-accent text-accent-foreground hover:bg-accent/90 sm:w-auto">
        {pending ? "Sending…" : "Register to bid"}
      </Button>
    </form>
  )
}
