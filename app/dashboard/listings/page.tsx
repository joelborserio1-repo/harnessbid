import Link from "next/link"
import { Plus } from "lucide-react"
import { PageFrame, PageHero } from "@/components/static-pages"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { vendorHorses } from "@/lib/listings"
import { LISTING_STATUS } from "@/components/listings/status"

export const metadata = { title: "Your listings | HarnessBid" }
const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? ""


export default async function ListingsPage() {
  const user = await requireUser("/dashboard/listings")
  const horses = await vendorHorses(getPool(), user.id)
  return (
    <PageFrame>
      <PageHero eyebrow="Seller" title="Your listings" description="Horses you're selling, and where each one is up to." />
      <section className="mx-auto max-w-5xl space-y-4 px-4 py-10 sm:px-6 lg:px-8">
        <Button asChild className="bg-accent text-accent-foreground hover:bg-accent/90">
          <Link href="/sell/horse"><Plus className="mr-2 h-4 w-4" /> List a horse</Link>
        </Button>
        {horses.length === 0 && <p className="text-sm text-muted-foreground">You haven&apos;t listed a horse yet.</p>}
        {horses.map((h) => {
          const st = LISTING_STATUS[h.status]
          const photo = h.photos.find((p) => p.isPrimary) ?? h.photos[0]
          return (
            <Link key={h.id} href={`/dashboard/listings/${h.id}`} className="block">
              <Card className="transition hover:border-accent">
                <CardContent className="flex items-center gap-4 p-4">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={photo ? `${BASE}/api/media/${photo.key}` : `${BASE}/placeholder.jpg`} alt="" className="h-16 w-20 rounded object-cover" />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{h.name}</p>
                    <p className="truncate text-sm text-muted-foreground">
                      {[h.sire && h.dam ? `${h.sire} x ${h.dam}` : null, h.sale ? `Lot ${h.sale.lotNumber}, ${h.sale.name}` : null].filter(Boolean).join(" · ") || "Details to complete"}
                    </p>
                  </div>
                  <Badge className={st?.className}>{st?.label ?? h.status}</Badge>
                </CardContent>
              </Card>
            </Link>
          )
        })}
      </section>
    </PageFrame>
  )
}
