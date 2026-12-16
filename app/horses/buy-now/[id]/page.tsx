import Link from "next/link"
import { notFound } from "next/navigation"
import { BadgeCheck } from "lucide-react"
import { BuyNowButton, OfferForm, OfferThread } from "@/components/private-treaty"
import { PageFrame } from "@/components/static-pages"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { currentUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { listingDetail } from "@/lib/private-treaty"
import { aud } from "@/lib/time"

export const metadata = { title: "Buy now | HarnessBid" }
export const dynamic = "force-dynamic"

export default async function BuyNowListingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await currentUser()
  const l = await listingDetail(getPool(), id, user?.id ?? null)
  if (!l || (l.status === "withdrawn" && l.thread.length === 0)) notFound()
  const isSeller = user?.id === l.sellerId
  const active = l.status === "active"
  const open = l.thread.find((o) => o.status === "pending")
  const waitingOnMe = open?.fromParty === "seller"

  return (
    <PageFrame>
      <section className="mx-auto grid max-w-7xl gap-8 px-4 py-8 sm:px-6 lg:grid-cols-3 lg:px-8">
        <div className="space-y-6 lg:col-span-2">
          <Link href="/horses/buy-now" className="text-sm text-muted-foreground hover:underline">← Buy now horses</Link>
          <div className="grid gap-2 sm:grid-cols-2">
            {l.images.slice(0, 4).map((src, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={src} src={src} alt={`${l.name} photo ${i + 1}`} className={`w-full rounded-lg object-cover ${i === 0 ? "aspect-[4/3] sm:col-span-2" : "aspect-[4/3]"}`} />
            ))}
          </div>
          <Card>
            <CardHeader><CardTitle className="font-sora text-lg">About {l.name}</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              {l.description && <p className="whitespace-pre-line text-sm text-muted-foreground">{l.description}</p>}
              <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                {l.details.map(([k, v]) => (
                  <div key={k} className="flex justify-between border-b py-1">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="font-medium capitalize">{v}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <Card className="lg:sticky lg:top-20">
            <CardContent className="space-y-4 p-5">
              <div>
                <h1 className="font-sora text-2xl font-semibold">{l.name}</h1>
                {l.pedigree && <p className="text-sm text-muted-foreground">{l.pedigree}</p>}
                <p className="mt-1 flex items-center gap-1 text-sm">
                  {l.verified && <BadgeCheck className="h-4 w-4 text-accent" />}
                  <Link href={`/sellers/${l.sellerSlug}`} className="hover:underline">{l.seller}</Link>
                </p>
              </div>

              {l.status === "sold" ? (
                <div className="rounded-md bg-secondary p-3">
                  <Badge>Sold</Badge>
                  <p className="mt-2 text-sm">
                    {user && l.buyerId === user.id
                      ? `You bought ${l.name} for ${aud(l.soldPriceCents)}. The vendor will contact you to arrange payment and the HarnessWeb transfer.`
                      : "This horse has been sold privately."}
                  </p>
                </div>
              ) : !active ? (
                <p className="rounded-md bg-secondary p-3 text-sm">No longer for sale.</p>
              ) : (
                <>
                  <div>
                    <p className="text-sm text-muted-foreground">{l.buyNowCents ? "Buy-now price" : "Price"}</p>
                    <p className="text-3xl font-bold">{l.buyNowCents ? aud(l.buyNowCents) : "Offers invited"}</p>
                    {l.acceptsOffers && (
                      <p className="text-sm text-muted-foreground">
                        {l.buyNowCents ? "The vendor also takes offers" : "Make the vendor an offer"}
                        {l.minOfferCents ? ` (from ${aud(l.minOfferCents)})` : ""}.
                      </p>
                    )}
                  </div>

                  {isSeller ? (
                    <Button asChild variant="outline" className="w-full"><Link href={`/dashboard/listings/${l.horseId}`}>Manage this listing and its offers</Link></Button>
                  ) : !user ? (
                    <Button asChild className="w-full bg-accent text-accent-foreground hover:bg-accent/90">
                      <Link href={`/login?next=${encodeURIComponent(`/horses/buy-now/${l.id}`)}`}>Sign in to buy or make an offer</Link>
                    </Button>
                  ) : !user.twoFactorEnabled ? (
                    <Button asChild className="w-full"><Link href={`/account/security?next=${encodeURIComponent(`/horses/buy-now/${l.id}`)}`}>Turn on two-factor to buy</Link></Button>
                  ) : (
                    <div className="space-y-4">
                      {l.buyNowCents && <BuyNowButton listingId={l.id} priceCents={l.buyNowCents} />}
                      {l.acceptsOffers && (!open || waitingOnMe) && (
                        <div className="border-t pt-4">
                          <OfferForm listingId={l.id} minOfferCents={l.minOfferCents} buyNowCents={l.buyNowCents} counter={waitingOnMe} />
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
              <p className="text-xs text-muted-foreground">
                Payment through HarnessBid isn&apos;t connected yet: once a sale is agreed, buyer and vendor arrange payment and the HarnessWeb transfer directly.
              </p>
            </CardContent>
          </Card>

          {l.thread.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="font-sora text-lg">Your offers</CardTitle></CardHeader>
              <CardContent><OfferThread offers={l.thread} listingId={l.id} role="buyer" /></CardContent>
            </Card>
          )}
        </div>
      </section>
    </PageFrame>
  )
}
