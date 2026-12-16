import Link from "next/link"
import { BadgeCheck } from "lucide-react"
import { EmptyStatePage, PageFrame, PageHero } from "@/components/static-pages"
import { Card, CardContent } from "@/components/ui/card"
import { getPool, hasDatabase } from "@/lib/db/pool"
import { activeListings } from "@/lib/private-treaty"
import { aud } from "@/lib/time"

export const metadata = { title: "Buy now horses | HarnessBid", description: "Standardbreds for sale now: buy at the listed price or make the vendor an offer." }
export const dynamic = "force-dynamic"

export default async function BuyNowHorsesPage() {
  const listings = hasDatabase() ? await activeListings(getPool()) : []
  if (!listings.length) {
    return (
      <EmptyStatePage
        icon={BadgeCheck}
        eyebrow="Buy now horses"
        title="No horses for private sale right now"
        description="Vendors can list approved horses here between sales, with a buy-now price, open offers, or both."
        primary={{ label: "Browse live auctions", href: "/auctions" }}
        secondary={{ label: "Sell your horse", href: "/sell/horse", variant: "outline" }}
        points={["Buy at the listed price", "Or make the vendor an offer", "Verified sellers"]}
      />
    )
  }
  return (
    <PageFrame>
      <PageHero
        eyebrow="Buy now horses"
        title="For sale now"
        description="Buy at the vendor's price, or make an offer they can accept, decline or counter. Every buyer has two-factor sign-in on."
      />
      <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {listings.map((l) => (
            <Link key={l.id} href={`/horses/buy-now/${l.id}`} className="group">
              <Card className="h-full overflow-hidden transition group-hover:border-accent">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={l.image} alt={l.name} className="aspect-[4/3] w-full object-cover" />
                <CardContent className="space-y-1 p-4">
                  <p className="font-sora text-lg font-semibold">{l.name}</p>
                  {l.pedigree && <p className="text-sm text-muted-foreground">{l.pedigree}</p>}
                  <p className="text-sm text-muted-foreground">
                    {[l.sex, l.foaledYear ? `foaled ${l.foaledYear}` : null, l.location].filter(Boolean).join(" · ")}
                  </p>
                  <div className="flex items-baseline justify-between pt-2">
                    <span className="text-lg font-semibold">{l.buyNowCents ? aud(l.buyNowCents) : "Offers invited"}</span>
                    {l.buyNowCents && l.acceptsOffers && <span className="text-xs font-medium text-accent">or make an offer</span>}
                  </div>
                  <p className="flex items-center gap-1 text-xs text-muted-foreground">
                    {l.verified && <BadgeCheck className="h-3.5 w-3.5 text-accent" />} {l.seller}
                  </p>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      </section>
    </PageFrame>
  )
}
