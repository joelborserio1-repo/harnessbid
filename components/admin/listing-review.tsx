"use client"

import { useActionState } from "react"
import { moderateAction } from "@/app/actions/listings"
import type { ActionState } from "@/app/actions/registration"
import { ActionMessage } from "@/components/forms"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import type { VendorHorse } from "@/lib/listings"

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? ""

export function ListingReview({ horse }: { horse: VendorHorse & { seller: string } }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(moderateAction, undefined)
  const facts = [
    ["Sex", horse.sex],
    ["Foaled", horse.foaledYear],
    ["Colour", horse.colour],
    ["Pedigree", horse.sire && horse.dam ? `${horse.sire} x ${horse.dam}${horse.damSire ? ` (${horse.damSire})` : ""}` : null],
    ["Microchip", horse.microchip],
    ["Best mile", horse.bestMile],
    ["Record", horse.raceRecord],
    ["Location", horse.locationText],
  ].filter(([, v]) => v)
  return (
    <Card className={state?.ok ? "opacity-60" : undefined}>
      <CardContent className="space-y-4 p-5">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="font-sora text-lg font-semibold">{horse.name}</h2>
          <span className="text-sm text-muted-foreground">from {horse.seller}</span>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {horse.photos.map((p) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={p.id} src={`${BASE}/api/media/${p.key}`} alt="" className="h-28 w-36 shrink-0 rounded object-cover" />
          ))}
        </div>
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          {facts.map(([k, v]) => (
            <div key={String(k)} className="flex gap-2"><dt className="w-24 shrink-0 text-muted-foreground">{k}</dt><dd>{String(v)}</dd></div>
          ))}
        </dl>
        <p className="whitespace-pre-line text-sm">{horse.description}</p>
        {horse.documents.length > 0 && (
          <p className="text-sm">
            Documents:{" "}
            {horse.documents.map((d) => (
              <a key={d.id} href={`${BASE}/api/documents/${d.id}`} target="_blank" rel="noreferrer" className="mr-3 text-primary underline">{d.title}</a>
            ))}
          </p>
        )}
        <ActionMessage state={state} />
        {!state?.ok && (
          <form action={action} className="flex flex-col gap-2 sm:flex-row">
            <input type="hidden" name="horseId" value={horse.id} />
            <Input name="note" placeholder="What the vendor needs to fix (required to send back)" />
            <Button type="submit" name="decision" value="reject" variant="outline" disabled={pending}>Send back</Button>
            <Button type="submit" name="decision" value="approve" disabled={pending} className="bg-accent text-accent-foreground hover:bg-accent/90">Approve</Button>
          </form>
        )}
      </CardContent>
    </Card>
  )
}
