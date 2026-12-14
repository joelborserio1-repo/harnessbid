import Link from "next/link"
import { ArrowRight, CalendarDays, FileText, Gavel, ShieldCheck, Timer, UserCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { HorseAuctionCard, MarketplaceCategory, SellerSaleEvent } from "@/lib/data/catalogue"
import { formatSaleTime } from "@/lib/time"

const assetPath = (path: string) => `${process.env.NEXT_PUBLIC_BASE_PATH || ""}${path}`
const aud = (dollars: number) => `A$${dollars.toLocaleString("en-AU", { maximumFractionDigits: 0 })}`
const TZ = "Australia/Sydney"

function dayParts(iso: string | null) {
  if (!iso) return null
  const d = new Date(iso)
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-AU", { timeZone: TZ, ...o }).format(d)
  return { weekday: part({ weekday: "short" }), day: part({ day: "numeric" }), month: part({ month: "short" }) }
}

/** Small gold rule with a label, used above section headings. */
function Eyebrow({ children, light }: { children: React.ReactNode; light?: boolean }) {
  return (
    <p className={`flex items-center gap-3 text-xs font-semibold uppercase tracking-[0.2em] ${light ? "text-accent" : "text-accent-foreground/70"}`}>
      <span className="h-px w-8 bg-accent" aria-hidden />
      {children}
    </p>
  )
}

function SectionHeading({ eyebrow, title, action }: { eyebrow: string; title: string; action?: { label: string; href: string } }) {
  return (
    <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <Eyebrow>{eyebrow}</Eyebrow>
        <h2 className="font-display mt-3 text-2xl font-semibold text-primary sm:text-3xl">{title}</h2>
      </div>
      {action && (
        <Link href={action.href} className="group inline-flex items-center gap-1 text-sm font-semibold text-primary hover:text-primary/80">
          {action.label} <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
        </Link>
      )}
    </div>
  )
}

function saleTiming(sale: SellerSaleEvent) {
  if (sale.status === "live") return sale.endsAt ? `Bidding open · last lot closes ${formatSaleTime(sale.endsAt)}` : "Bidding open"
  if (sale.status === "scheduled") return sale.startsAt ? `Bidding opens ${formatSaleTime(sale.startsAt)}` : "Dates to be announced"
  return sale.endsAt ? `Closed ${formatSaleTime(sale.endsAt)}` : "Closed"
}

function StatusPill({ status }: { status: string }) {
  if (status === "live") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-accent px-2.5 py-0.5 text-xs font-semibold text-accent-foreground">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" aria-hidden /> Bidding open
      </span>
    )
  }
  return (
    <span className="inline-flex rounded-full border border-current/30 px-2.5 py-0.5 text-xs font-semibold">
      {status === "scheduled" ? "Upcoming" : "Closed"}
    </span>
  )
}

export function HeroSection({ featured }: { featured: SellerSaleEvent | null }) {
  return (
    <section className="relative isolate overflow-hidden bg-primary text-primary-foreground">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={assetPath("/thekingman.jpg")}
        alt=""
        className="absolute inset-0 -z-10 h-full w-full object-cover object-[70%_center]"
      />
      {/* Navy wash: solid behind the words, opening up to the photo on the right. */}
      <div className="absolute inset-0 -z-10 bg-gradient-to-b from-primary/95 via-primary/85 to-primary/70 lg:bg-gradient-to-r lg:from-primary lg:via-primary/90 lg:to-primary/30" aria-hidden />

      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-16 sm:px-6 sm:py-20 lg:grid-cols-[1.25fr_1fr] lg:items-center lg:px-8 lg:py-28">
        <div className="max-w-2xl">
          <Eyebrow light>Standardbred auctions online</Eyebrow>
          <h1 className="font-display mt-5 text-4xl font-semibold leading-[1.1] sm:text-5xl lg:text-6xl">
            The sale ring,
            <span className="block text-accent">online.</span>
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-primary-foreground/85">
            Timed auctions for pacers and trotters, run the way a sale should be. Every bidder is approved before they bid,
            reserves are protected, and a late bid extends the close.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Button asChild size="lg" className="bg-accent text-accent-foreground hover:bg-accent/90">
              <Link href="/sale-events">View sales</Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="border-primary-foreground/40 bg-transparent text-primary-foreground hover:bg-primary-foreground/10 hover:text-primary-foreground">
              <Link href="/sell/horse">Sell a horse</Link>
            </Button>
          </div>
        </div>

        {featured && (
          <Link
            href={`/sale-events/${featured.slug}`}
            className="group block rounded-lg border border-primary-foreground/15 bg-primary/70 p-6 backdrop-blur-sm transition hover:border-accent/60"
          >
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">{featured.status === "live" ? "Now selling" : "Next sale"}</p>
              <StatusPill status={featured.status} />
            </div>
            <p className="font-display mt-4 text-2xl font-semibold">{featured.name}</p>
            <p className="mt-2 text-sm text-primary-foreground/75">{featured.lotCount} {featured.lotCount === 1 ? "lot" : "lots"}</p>
            <div className="mt-5 space-y-2 border-t border-primary-foreground/15 pt-4 text-sm text-primary-foreground/85">
              {featured.startsAt && (
                <p className="flex items-center gap-2"><CalendarDays className="h-4 w-4 text-accent" /> Opens {formatSaleTime(featured.startsAt)}</p>
              )}
              {featured.firstCloseAt && (
                <p className="flex items-center gap-2"><Timer className="h-4 w-4 text-accent" /> First lot closes {formatSaleTime(featured.firstCloseAt)}</p>
              )}
            </div>
            <p className="mt-5 inline-flex items-center gap-1 text-sm font-semibold text-accent">
              View catalogue <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </p>
          </Link>
        )}
      </div>
    </section>
  )
}

export function SalesSection({ sales }: { sales: SellerSaleEvent[] }) {
  return (
    <section className="bg-background py-16 sm:py-20">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeading eyebrow="Sale calendar" title="Current and upcoming sales" action={{ label: "All sales", href: "/sale-events" }} />
        {sales.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border bg-card p-8 text-center">
            <p className="font-display text-lg font-semibold text-primary">No sales are scheduled right now</p>
            <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
              Vendors can enter horses now; we&apos;ll catalogue them for the next sale.
            </p>
            <Button asChild className="mt-5 bg-primary text-primary-foreground hover:bg-primary/90">
              <Link href="/sell/horse">Enter a horse</Link>
            </Button>
          </div>
        ) : (
          <div className="grid gap-5 lg:grid-cols-3">
            {sales.map((sale) => {
              const when = dayParts(sale.status === "live" ? sale.firstCloseAt : sale.startsAt)
              return (
                <Link
                  key={sale.id}
                  href={`/sale-events/${sale.slug}`}
                  className="group flex overflow-hidden rounded-lg border border-border bg-card transition hover:border-accent hover:shadow-md"
                >
                  <div className="flex w-24 shrink-0 flex-col items-center justify-center bg-primary px-2 py-5 text-primary-foreground">
                    {when ? (
                      <>
                        <span className="text-xs uppercase tracking-widest text-accent">{when.weekday}</span>
                        <span className="font-display text-4xl font-semibold leading-none">{when.day}</span>
                        <span className="mt-1 text-xs uppercase tracking-widest">{when.month}</span>
                      </>
                    ) : (
                      <CalendarDays className="h-6 w-6 text-accent" />
                    )}
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col p-5">
                    <div className="text-primary"><StatusPill status={sale.status} /></div>
                    <h3 className="font-display mt-3 text-lg font-semibold text-primary group-hover:underline">{sale.name}</h3>
                    <p className="mt-1 text-sm text-muted-foreground">{saleTiming(sale)}</p>
                    <p className="mt-auto pt-4 text-sm font-medium text-foreground">
                      {sale.lotCount} {sale.lotCount === 1 ? "lot" : "lots"} · <span className="text-primary">Catalogue</span>
                    </p>
                  </div>
                </Link>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}

export function LotsSection({ lots }: { lots: HorseAuctionCard[] }) {
  if (lots.length === 0) return null
  return (
    <section className="border-t border-border bg-secondary/40 py-16 sm:py-20">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeading eyebrow="In the catalogue" title="Lots closing soon" action={{ label: "All lots", href: "/auctions" }} />
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {lots.map((lot) => {
            const pedigree = lot.title.split(" - ")[1]
            const timing = lot.endTime === "Closed" ? "Closed" : lot.endTime.startsWith("Lot") ? "Upcoming" : `Closes in ${lot.endTime}`
            return (
              <Link key={lot.id} href={`/auctions/${lot.id}`} className="group overflow-hidden rounded-lg border border-border bg-card transition hover:border-accent hover:shadow-md">
                <div className="relative aspect-[4/3] overflow-hidden bg-muted">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={lot.image} alt={lot.name} loading="lazy" className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]" />
                  <span className="font-display absolute left-0 top-4 bg-primary px-3 py-1 text-sm font-semibold text-primary-foreground">
                    Lot {lot.lotNumber}
                  </span>
                  <span className="absolute bottom-3 right-3 inline-flex items-center gap-1 rounded bg-primary/90 px-2 py-1 text-xs font-medium text-primary-foreground">
                    <Timer className="h-3.5 w-3.5 text-accent" /> {timing}
                  </span>
                </div>
                <div className="p-5">
                  <h3 className="text-lg font-semibold text-primary">{lot.name}</h3>
                  {pedigree && <p className="mt-0.5 text-sm text-muted-foreground">{pedigree}</p>}
                  <div className="mt-4 flex items-end justify-between border-t border-border pt-3">
                    <div>
                      <p className="text-xs uppercase tracking-wider text-muted-foreground">{lot.bids ? "Current bid" : "Opening bid"}</p>
                      <p className="text-xl font-semibold tabular-nums text-foreground">{aud(lot.currentBid)}</p>
                    </div>
                    <p className="text-right text-sm text-muted-foreground">
                      {lot.bids} {lot.bids === 1 ? "bid" : "bids"}
                      <span className="block text-xs">{lot.location}</span>
                    </p>
                  </div>
                </div>
              </Link>
            )
          })}
        </div>
      </div>
    </section>
  )
}

const STEPS = [
  { icon: UserCheck, title: "Register for the sale", body: "Verify your account with an authenticator app and request a bidding limit. We approve bidders before the sale opens." },
  { icon: FileText, title: "Study the catalogue", body: "Photos, pedigree and race record for every lot. Approved bidders can open the vet reports and x-rays." },
  { icon: Gavel, title: "Bid your maximum", body: "We bid for you only as much as needed to keep you in front. A bid in the final minutes extends the close." },
  { icon: ShieldCheck, title: "Settle under the conditions", body: "If you win, payment and collection follow the sale's published conditions. Reserves are never shown." },
]

export function HowItWorks() {
  return (
    <section className="bg-primary py-16 text-primary-foreground sm:py-20">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Eyebrow light>For buyers</Eyebrow>
        <h2 className="font-display mt-3 text-2xl font-semibold sm:text-3xl">How a HarnessBid sale works</h2>
        <ol className="mt-10 grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((s, i) => (
            <li key={s.title} className="border-t border-accent/50 pt-5">
              <div className="flex items-center gap-3">
                <span className="font-display text-3xl font-semibold text-accent">{i + 1}</span>
                <s.icon className="h-5 w-5 text-primary-foreground/60" aria-hidden />
              </div>
              <h3 className="mt-3 font-semibold">{s.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-primary-foreground/75">{s.body}</p>
            </li>
          ))}
        </ol>
        <Button asChild variant="outline" className="mt-10 border-primary-foreground/40 bg-transparent text-primary-foreground hover:bg-primary-foreground/10 hover:text-primary-foreground">
          <Link href="/help">Buying guide and FAQs</Link>
        </Button>
      </div>
    </section>
  )
}

export function SellAndMarketplace({ categories }: { categories: MarketplaceCategory[] }) {
  return (
    <section className="bg-background py-16 sm:py-20">
      <div className="mx-auto grid max-w-7xl gap-6 px-4 sm:px-6 lg:grid-cols-[1.6fr_1fr] lg:px-8">
        <div className="rounded-lg border border-border bg-card p-8 sm:p-10">
          <Eyebrow>For vendors</Eyebrow>
          <h2 className="font-display mt-3 text-2xl font-semibold text-primary sm:text-3xl">Offer your horse to approved buyers</h2>
          <ul className="mt-6 grid gap-4 text-sm sm:grid-cols-2">
            {[
              ["List from your phone", "Photos, pedigree and race record in a few minutes."],
              ["Reviewed before cataloguing", "Our team checks every entry before it goes in a sale."],
              ["Vet reports kept private", "Only approved bidders can open them, and every view is logged."],
              ["Your reserve stays private", "Bidders only see whether it has been met."],
            ].map(([title, body]) => (
              <li key={title} className="border-l-2 border-accent pl-4">
                <p className="font-semibold text-foreground">{title}</p>
                <p className="mt-1 text-muted-foreground">{body}</p>
              </li>
            ))}
          </ul>
          <div className="mt-8 flex flex-wrap gap-3">
            <Button asChild className="bg-primary text-primary-foreground hover:bg-primary/90">
              <Link href="/sell/horse">Enter a horse</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/pricing">Fees</Link>
            </Button>
          </div>
        </div>

        <div className="flex flex-col rounded-lg bg-secondary p-8">
          <Eyebrow>Also on HarnessBid</Eyebrow>
          <h2 className="font-display mt-3 text-xl font-semibold text-primary">Gear and equipment</h2>
          <p className="mt-2 text-sm text-muted-foreground">Buy and sell sulkies, harness, floats and stable equipment at a fixed price.</p>
          {categories.length > 0 && (
            <ul className="mt-5 space-y-2 text-sm">
              {categories.slice(0, 4).map((c) => (
                <li key={c.id}>
                  <Link href={c.href} className="inline-flex items-center gap-1 text-foreground hover:text-primary hover:underline">
                    <ArrowRight className="h-3.5 w-3.5 text-accent" /> {c.name}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Link href="/marketplace" className="mt-auto pt-6 text-sm font-semibold text-primary hover:underline">Browse the marketplace</Link>
        </div>
      </div>
    </section>
  )
}
