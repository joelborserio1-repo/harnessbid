import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { CalendarClock, Gavel, Timer } from "lucide-react"
import { PageFrame } from "@/components/static-pages"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { currentUser } from "@/lib/auth/server"
import { getSaleCatalogue } from "@/lib/data/catalogue"
import { getPool } from "@/lib/db/pool"
import { myRegistrations } from "@/lib/registrations"
import { formatSaleTime } from "@/lib/time"

export const dynamic = "force-dynamic"

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const sale = (await getSaleCatalogue(slug)).data
  if (!sale) return { title: "Sale not found | HarnessBid" }
  const description = `${sale.lots.length} standardbreds by timed online auction. Bidding opens ${formatSaleTime(sale.startsAt)}.`
  return {
    title: `${sale.name} | HarnessBid`,
    description,
    openGraph: { title: sale.name, description, images: sale.lots[0]?.image ? [sale.lots[0].image] : undefined },
  }
}

export default async function SaleCataloguePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const [{ data: sale }, user] = await Promise.all([getSaleCatalogue(slug), currentUser()])
  if (!sale) notFound()
  const reg = user ? (await myRegistrations(getPool(), user.id)).find((r) => r.saleId === sale.id) : undefined
  const closed = sale.status === "closed"

  return (
    <PageFrame>
      <section className="bg-primary py-10 sm:py-14">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <Badge className="bg-accent text-accent-foreground">{sale.status === "live" ? "Bidding open" : closed ? "Sale closed" : "Upcoming sale"}</Badge>
          <h1 className="mt-3 font-sora text-3xl font-semibold text-primary-foreground sm:text-5xl">{sale.name}</h1>
          <p className="mt-3 max-w-3xl text-primary-foreground/75">{sale.description}</p>
          <div className="mt-6 grid gap-3 text-sm text-primary-foreground/90 sm:grid-cols-3">
            <p className="flex items-center gap-2"><CalendarClock className="h-4 w-4 text-accent" /> Opens {formatSaleTime(sale.startsAt)}</p>
            <p className="flex items-center gap-2"><Timer className="h-4 w-4 text-accent" /> First lot closes {formatSaleTime(sale.firstCloseAt)}</p>
            <p className="flex items-center gap-2"><Gavel className="h-4 w-4 text-accent" /> Lots close {sale.closeGapSeconds / 60} min apart; late bids extend {sale.softCloseSeconds / 60} min</p>
          </div>
          {!closed && (
            <div className="mt-6 flex flex-wrap items-center gap-3">
              {reg?.status === "approved" ? (
                <p className="rounded-md bg-primary-foreground/10 px-4 py-2 text-primary-foreground">You&apos;re bidder <strong>{reg.paddleNumber}</strong> in this sale.</p>
              ) : reg?.status === "pending" ? (
                <p className="rounded-md bg-primary-foreground/10 px-4 py-2 text-primary-foreground">Your registration is being reviewed.</p>
              ) : (
                <Button asChild className="bg-accent text-accent-foreground hover:bg-accent/90">
                  <Link href={`/sale-events/${sale.slug}/register`}>Register to bid</Link>
                </Button>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <h2 className="font-sora text-2xl font-semibold">Catalogue · {sale.lots.length} lots</h2>
        <div className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {sale.lots.map((lot) => (
            <Link key={lot.id} href={`/auctions/${lot.id}`} className="group">
              <Card className="h-full overflow-hidden border-border/60 transition hover:border-accent">
                <div className="relative aspect-[4/3] overflow-hidden bg-muted">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={lot.image} alt={lot.name} className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105" loading="lazy" />
                  <span className="absolute left-3 top-3 rounded bg-primary px-2 py-1 text-sm font-semibold text-primary-foreground">Lot {lot.lotNumber}{lot.endTime.startsWith("Lot") ? "" : ` · ${lot.endTime}`}</span>
                </div>
                <CardContent className="p-5">
                  <h3 className="font-sora text-lg font-semibold">{lot.name}</h3>
                  <p className="text-sm text-muted-foreground">{lot.title.split(" - ")[1] ?? ""}</p>
                  <div className="mt-4 flex items-end justify-between border-t pt-3 text-sm">
                    <div>
                      <p className="text-xs text-muted-foreground">{lot.bids ? "Current bid" : "Opening bid"}</p>
                      <p className="text-lg font-semibold">A${lot.currentBid.toLocaleString("en-AU")}</p>
                    </div>
                    <p className="text-muted-foreground">{lot.bids} bids · {lot.seller}</p>
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
        {sale.conditions && (
          <details className="mt-10 rounded-lg border p-4 text-sm">
            <summary className="cursor-pointer font-medium">Conditions of sale</summary>
            <p className="mt-3 whitespace-pre-line text-muted-foreground">{sale.conditions}</p>
          </details>
        )}
      </section>
    </PageFrame>
  )
}
