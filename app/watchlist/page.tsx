import Link from "next/link"
import { Heart } from "lucide-react"
import { WatchButton } from "@/components/auction/live-lot"
import { EmptyStatePage, PageFrame, PageHero } from "@/components/static-pages"
import { Card, CardContent } from "@/components/ui/card"
import { currentUser } from "@/lib/auth/server"
import { getWatchedLots } from "@/lib/data/catalogue"

export const metadata = { title: "Watchlist | HarnessBid" }
export const dynamic = "force-dynamic"

const STATUS_LABEL: Record<string, string> = { open: "Bidding open", scheduled: "Upcoming", paused: "Paused", closed: "Closed", withdrawn: "Withdrawn" }

export default async function WatchlistPage() {
  const user = await currentUser()
  if (!user) {
    return (
      <EmptyStatePage
        icon={Heart}
        eyebrow="Watchlist"
        title="Sign in to see your watchlist"
        description="Watch lots to follow them in one place. We'll tell you when they open, when they're about to close, and how they finish."
        primary={{ label: "Sign in", href: "/login?next=/watchlist" }}
        secondary={{ label: "Browse auctions", href: "/auctions", variant: "outline" }}
        points={["Opening alerts", "Closing-soon reminders", "Results"]}
      />
    )
  }
  const lots = await getWatchedLots(user.id)
  if (lots.length === 0) {
    return (
      <EmptyStatePage
        icon={Heart}
        eyebrow="Watchlist"
        title="Your watchlist is empty"
        description="Press Watch on any lot to follow it here. We'll tell you when it opens, when it's about to close, and how it finishes."
        primary={{ label: "Browse auctions", href: "/auctions" }}
        secondary={{ label: "Sale events", href: "/sale-events", variant: "outline" }}
        points={["Opening alerts", "Closing-soon reminders", "Results"]}
      />
    )
  }

  return (
    <PageFrame>
      <PageHero eyebrow="Watchlist" title={`${lots.length} ${lots.length === 1 ? "lot" : "lots"} you're watching`} description="Soonest to close first. Alerts for these lots appear in your notifications." />
      <section className="mx-auto grid max-w-7xl gap-6 px-4 py-10 sm:grid-cols-2 sm:px-6 lg:grid-cols-3 lg:px-8">
        {lots.map((lot) => {
          const finished = lot.status === "closed" || lot.status === "withdrawn"
          return (
            <Card key={lot.id} className={`h-full overflow-hidden border-border/60 ${finished ? "opacity-75" : ""}`}>
              <Link href={`/auctions/${lot.id}`} className="group block">
                <div className="relative aspect-[4/3] overflow-hidden bg-muted">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={lot.image} alt={lot.name} className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105" loading="lazy" />
                  <span className="absolute left-3 top-3 rounded bg-primary px-2 py-1 text-sm font-semibold text-primary-foreground">
                    Lot {lot.lotNumber} · {lot.status === "open" ? lot.endTime : STATUS_LABEL[lot.status]}
                  </span>
                </div>
              </Link>
              <CardContent className="space-y-3 p-5">
                <div>
                  <Link href={`/auctions/${lot.id}`} className="font-sora text-lg font-semibold hover:underline">{lot.name}</Link>
                  <p className="text-sm text-muted-foreground">
                    <Link href={`/sale-events/${lot.saleSlug}`} className="hover:underline">{lot.saleName}</Link>
                  </p>
                </div>
                <div className="flex items-end justify-between border-t pt-3 text-sm">
                  <div>
                    <p className="text-xs text-muted-foreground">{lot.bids ? (finished ? "Final bid" : "Current bid") : "Opening bid"}</p>
                    <p className="text-lg font-semibold">A${lot.currentBid.toLocaleString("en-AU")}</p>
                  </div>
                  <p className="text-muted-foreground">{lot.bids} bids</p>
                </div>
                <WatchButton lotId={lot.id} watching />
              </CardContent>
            </Card>
          )
        })}
      </section>
    </PageFrame>
  )
}
