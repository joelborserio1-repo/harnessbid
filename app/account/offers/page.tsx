import Link from "next/link"
import { Tag } from "lucide-react"
import { PageFrame, PageHero } from "@/components/static-pages"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { offersAwaitingSeller, offersByBuyer } from "@/lib/private-treaty"
import { aud } from "@/lib/time"

export const metadata = { title: "Offers | HarnessBid" }
export const dynamic = "force-dynamic"

export default async function OffersPage() {
  const user = await requireUser("/account/offers")
  const [mine, waiting] = await Promise.all([offersByBuyer(getPool(), user.id), offersAwaitingSeller(getPool(), user.id)])
  return (
    <PageFrame>
      <PageHero eyebrow="Your account" title="Offers" description="Offers you've made on Buy now horses, and offers waiting on your horses." />
      <section className="mx-auto max-w-4xl space-y-6 px-4 py-10 sm:px-6 lg:px-8">
        {waiting.length > 0 && (
          <Card className="border-accent/50">
            <CardHeader><CardTitle className="font-sora text-lg">Waiting for your answer</CardTitle></CardHeader>
            <CardContent>
              <ul className="divide-y text-sm">
                {waiting.map((w) => (
                  <li key={w.horseId} className="flex items-center justify-between py-2">
                    <span>{w.horse}: {w.count} open offer{w.count === 1 ? "" : "s"}</span>
                    <Link href={`/dashboard/listings/${w.horseId}#buy-now`} className="text-primary underline">Respond</Link>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
        <Card>
          <CardHeader><CardTitle className="font-sora text-lg">Offers you&apos;ve made</CardTitle></CardHeader>
          <CardContent>
            {mine.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Tag className="h-4 w-4" /> None yet. <Link href="/horses/buy-now" className="text-primary underline">See horses for sale now</Link>
              </p>
            ) : (
              <ul className="divide-y text-sm">
                {mine.map((m) => (
                  <li key={m.listingId} className="flex flex-wrap items-center gap-2 py-3">
                    <Link href={`/horses/buy-now/${m.listingId}`} className="font-medium hover:underline">{m.horse}</Link>
                    <span className="text-muted-foreground">
                      {m.latest.fromParty === "seller" ? "Vendor countered with" : m.latest.kind === "buy_now" ? "Bought now at" : "You offered"} {aud(m.latest.amountCents)}
                    </span>
                    <Badge variant={m.latest.status === "pending" ? "default" : "outline"}>
                      {m.soldToYou ? "bought" : m.latest.status === "pending" ? (m.latest.fromParty === "seller" ? "your turn" : "waiting on vendor") : m.latest.status}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </section>
    </PageFrame>
  )
}
