import Link from "next/link"
import { notFound } from "next/navigation"
import { DocumentManager } from "@/components/listings/document-manager"
import { HorseForm } from "@/components/listings/horse-form"
import { PhotoManager } from "@/components/listings/photo-manager"
import { SubmitListing, WithdrawLot } from "@/components/listings/submit-listing"
import { PageFrame } from "@/components/static-pages"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { getHorseForEdit, isHorseOwner, MIN_PHOTOS } from "@/lib/listings"
import { LISTING_STATUS } from "@/components/listings/status"

export const metadata = { title: "Edit listing | HarnessBid" }

export default async function EditListingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await requireUser(`/dashboard/listings/${id}`)
  if (!/^[0-9a-f-]{36}$/i.test(id) || !(await isHorseOwner(getPool(), id, user.id))) notFound()
  const horse = await getHorseForEdit(getPool(), id)
  const editable = ["draft", "rejected", "pending_review"].includes(horse.status)
  const st = LISTING_STATUS[horse.status]
  const ready = horse.photos.length >= MIN_PHOTOS && (horse.description?.length ?? 0) >= 40

  return (
    <PageFrame>
      <section className="bg-primary py-8">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 sm:px-6 lg:px-8">
          <Link href="/dashboard/listings" className="text-sm text-primary-foreground/70 hover:underline">← Your listings</Link>
          <h1 className="w-full font-sora text-3xl font-semibold text-primary-foreground">{horse.name}</h1>
          <Badge className={st?.className}>{st?.label}</Badge>
          {horse.sale && <span className="text-sm text-primary-foreground/80">Lot {horse.sale.lotNumber} in {horse.sale.name}</span>}
        </div>
      </section>
      <section className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
        {horse.status === "rejected" && horse.moderationNote && (
          <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900"><strong>Changes requested:</strong> {horse.moderationNote}</p>
        )}
        {horse.status === "pending_review" && (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">HarnessBid is reviewing this listing. You can still make changes.</p>
        )}

        <Card>
          <CardHeader><CardTitle className="font-sora text-lg">Photos ({horse.photos.length})</CardTitle></CardHeader>
          <CardContent><PhotoManager horseId={horse.id} photos={horse.photos} editable={editable} minPhotos={MIN_PHOTOS} /></CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="font-sora text-lg">Details</CardTitle></CardHeader>
          <CardContent><HorseForm horse={horse} readOnly={!editable} /></CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="font-sora text-lg">Vet reports and x-rays</CardTitle></CardHeader>
          <CardContent><DocumentManager horseId={horse.id} documents={horse.documents} /></CardContent>
        </Card>

        {["draft", "rejected"].includes(horse.status) && (
          <Card>
            <CardHeader><CardTitle className="font-sora text-lg">Ready to sell?</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              <ul className="space-y-1">
                <li>{horse.photos.length >= MIN_PHOTOS ? "✓" : "○"} At least {MIN_PHOTOS} photos</li>
                <li>{(horse.description?.length ?? 0) >= 40 ? "✓" : "○"} A description</li>
                <li>{horse.documents.length > 0 ? "✓" : "○"} Vet report (recommended)</li>
              </ul>
              {ready ? <SubmitListing horseId={horse.id} /> : <p className="text-muted-foreground">Finish the items above, then submit for review.</p>}
            </CardContent>
          </Card>
        )}

        {horse.sale && horse.sale.saleStatus !== "draft" && horse.sale.lotState === "scheduled" && (
          <Card>
            <CardHeader><CardTitle className="font-sora text-lg">Withdraw from {horse.sale.name}</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p className="text-muted-foreground">You can withdraw until bidding opens. Watchers will be told.</p>
              <WithdrawLot lotId={horse.sale.lotId} />
            </CardContent>
          </Card>
        )}
      </section>
    </PageFrame>
  )
}
