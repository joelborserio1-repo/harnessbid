/**
 * Home page sections, styled to match Harnesslink (staging.harnesslink.com):
 * rounded photo cards with Playfair headlines, white bordered panels, Barlow Condensed
 * uppercase section labels with a gold dot, Source Sans body, Heebo buttons.
 */
import Link from "next/link"
import { ArrowRight, FileText, Gavel, ShieldCheck, Timer, UserCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { HorseAuctionCard, MarketplaceCategory, SellerSaleEvent } from "@/lib/data/catalogue"
import { formatSaleTime } from "@/lib/time"

const assetPath = (path: string) => `${process.env.NEXT_PUBLIC_BASE_PATH || ""}${path}`
const aud = (dollars: number) => `A$${dollars.toLocaleString("en-AU", { maximumFractionDigits: 0 })}`

/** Gold dot, pulsing when something is live (Harnesslink's "Latest news" marker). */
function GoldDot({ live }: { live?: boolean }) {
  return (
    <span className="relative flex h-2.5 w-2.5" aria-hidden>
      {live && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-60" />}
      <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-accent" />
    </span>
  )
}

function SectionLabel({ children, live, className = "" }: { children: React.ReactNode; live?: boolean; className?: string }) {
  return (
    <h2 className={`font-display flex items-center gap-2 text-[22px] leading-none text-primary sm:text-[28px] ${className}`}>
      <GoldDot live={live} />
      {children}
    </h2>
  )
}

function SectionHead({ title, action }: { title: string; action?: { label: string; href: string } }) {
  return (
    <div className="mb-5 flex items-end justify-between gap-4">
      <SectionLabel>{title}</SectionLabel>
      {action && (
        <Link href={action.href} className="group inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
          {action.label} <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
        </Link>
      )}
    </div>
  )
}

/** Small translucent pill on photos, like Harnesslink's region tag. */
function PhotoTag({ children }: { children: React.ReactNode }) {
  return <span className="font-ui inline-flex rounded-full bg-black/45 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-white backdrop-blur-sm">{children}</span>
}

/** Thin rule then text, like the date line under Harnesslink headlines. */
function RuleLine({ children }: { children: React.ReactNode }) {
  return (
    <p className="font-ui flex items-center gap-3 text-[13px] font-semibold uppercase tracking-[0.08em] text-white/85">
      <span className="h-0.5 w-7 rounded bg-white/80" aria-hidden />
      {children}
    </p>
  )
}

function saleTiming(sale: SellerSaleEvent) {
  if (sale.status === "live") return sale.endsAt ? `Last lot closes ${formatSaleTime(sale.endsAt)}` : "Bidding open"
  if (sale.status === "scheduled") return sale.startsAt ? `Opens ${formatSaleTime(sale.startsAt)}` : "Dates to be announced"
  return sale.endsAt ? `Closed ${formatSaleTime(sale.endsAt)}` : "Closed"
}

function StatusText({ status }: { status: string }) {
  const style = status === "live" ? "text-[#1F7A3A]" : status === "scheduled" ? "text-primary" : "text-muted-foreground"
  return <span className={`font-ui text-[11px] font-bold uppercase tracking-[0.08em] ${style}`}>{status === "live" ? "Bidding open" : status === "scheduled" ? "Upcoming" : "Closed"}</span>
}

export function HeroSection({ sales }: { sales: SellerSaleEvent[] }) {
  const featured = sales[0] ?? null
  return (
    <section className="mx-auto grid max-w-7xl gap-4 px-4 pt-4 sm:px-6 lg:grid-cols-[2fr_1fr] lg:px-8 lg:pt-6">
      {/* Photo card */}
      <div className="relative isolate min-h-[420px] overflow-hidden rounded-xl bg-primary sm:min-h-[480px]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={assetPath("/thekingman.jpg")} alt="" className="absolute inset-0 -z-10 h-full w-full object-cover object-[65%_center]" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-t from-black/90 via-black/65 to-black/35 sm:from-black/85 sm:via-black/45 sm:to-black/10" aria-hidden />
        <div className="flex h-full min-h-[420px] flex-col justify-end p-6 sm:min-h-[480px] sm:p-10">
          <div><PhotoTag>Standardbred auctions</PhotoTag></div>
          <h1 className="font-serif mt-4 max-w-xl text-[34px] font-bold leading-[1.08] tracking-[-0.04em] text-white sm:text-5xl">
            The sale ring, online.
          </h1>
          <p className="mt-4 max-w-xl text-lg leading-relaxed text-white/90">
            Timed auctions for pacers and trotters. Every bidder is approved before they bid, reserves are protected, and a late bid extends the close.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Button asChild size="lg" className="bg-accent text-primary hover:bg-accent/90">
              <Link href="/sale-events">View sales</Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="border-white/60 bg-transparent text-white hover:bg-white/10 hover:text-white">
              <Link href="/sell/horse">Sell a horse</Link>
            </Button>
          </div>
          <div className="mt-6"><RuleLine>Part of the Harnesslink network</RuleLine></div>
        </div>
      </div>

      {/* Side panel: what's selling */}
      <aside className="flex flex-col overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-center justify-between gap-2 px-4 pt-4">
          <SectionLabel live={featured?.status === "live"} className="!text-[22px]">{featured?.status === "live" ? "Now selling" : "Sales"}</SectionLabel>
          <Link href="/sale-events" className="text-xs text-muted-foreground hover:text-primary">All sales</Link>
        </div>
        {sales.length === 0 ? (
          <div className="flex flex-1 flex-col items-start justify-center gap-3 p-5 text-sm text-muted-foreground">
            <p>No sales are scheduled right now. Vendors can enter horses for the next one.</p>
            <Button asChild size="sm"><Link href="/sell/horse">Enter a horse</Link></Button>
          </div>
        ) : (
          <ul className="mt-3 flex-1 divide-y divide-border border-t border-border">
            {sales.slice(0, 4).map((sale) => (
              <li key={sale.id}>
                <Link href={`/sale-events/${sale.slug}`} className="block px-4 py-4 transition hover:bg-secondary/60">
                  <p className="text-xs text-muted-foreground">
                    <StatusText status={sale.status} /> · {sale.lotCount} {sale.lotCount === 1 ? "lot" : "lots"}
                  </p>
                  <p className="font-serif mt-1 text-[17px] font-bold leading-snug text-primary">{sale.name}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{saleTiming(sale)}</p>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {sales.length < 4 && (
          <div className="mx-4 mb-4 rounded-lg bg-secondary p-4 text-sm">
            <p className="font-semibold text-primary">New to bidding?</p>
            <p className="mt-1 text-muted-foreground">Create an account once, then register for each sale. We approve bidders before bidding opens.</p>
            <Link href="/register" className="mt-2 inline-block font-semibold text-primary hover:underline">Create an account →</Link>
          </div>
        )}
        <Link href="/sale-events" className="border-t border-border py-3 text-center text-sm font-semibold text-primary hover:underline">
          Sale calendar →
        </Link>
      </aside>
    </section>
  )
}

export function LotsSection({ lots }: { lots: HorseAuctionCard[] }) {
  if (lots.length === 0) return null
  return (
    <section className="mx-auto max-w-7xl px-4 pt-12 sm:px-6 lg:px-8">
      <SectionHead title="Closing soon" action={{ label: "All lots", href: "/auctions" }} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {lots.map((lot) => {
          const pedigree = lot.title.split(" - ")[1]
          const timing = lot.endTime === "Closed" ? "Closed" : lot.endTime.startsWith("Lot") ? "Upcoming" : `Closes in ${lot.endTime}`
          return (
            <Link key={lot.id} href={`/auctions/${lot.id}`} className="group flex flex-col overflow-hidden rounded-xl border border-border bg-card transition hover:border-primary/40">
              <div className="relative aspect-[16/10] overflow-hidden bg-muted">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={lot.image} alt={lot.name} loading="lazy" className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]" />
                <div className="absolute left-3 top-3"><PhotoTag>Lot {lot.lotNumber}</PhotoTag></div>
              </div>
              <div className="flex flex-1 flex-col p-4">
                <p className="font-ui text-[11px] font-bold uppercase tracking-[0.08em] text-[#1F7A3A]">
                  <Timer className="mr-1 inline h-3.5 w-3.5 -translate-y-px" />{timing}
                  <span className="font-normal normal-case tracking-normal text-muted-foreground"> · {lot.location}</span>
                </p>
                <h3 className="font-serif mt-1 text-[17px] font-bold leading-snug text-primary group-hover:underline">{lot.name}</h3>
                {pedigree && <p className="text-sm text-muted-foreground">{pedigree}</p>}
                <div className="mt-auto flex items-end justify-between border-t border-border pt-3 mt-4">
                  <div>
                    <p className="font-ui text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">{lot.bids ? "Current bid" : "Opening bid"}</p>
                    <p className="text-xl font-bold tabular-nums text-foreground">{aud(lot.currentBid)}</p>
                  </div>
                  <p className="text-sm text-muted-foreground">{lot.bids} {lot.bids === 1 ? "bid" : "bids"}</p>
                </div>
              </div>
            </Link>
          )
        })}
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
    <section className="mx-auto max-w-7xl px-4 pt-12 sm:px-6 lg:px-8">
      <div className="rounded-xl bg-primary p-6 text-white sm:p-10">
        <h2 className="font-display flex items-center gap-2 text-[22px] leading-none sm:text-[28px]"><GoldDot /> How a sale works</h2>
        <ol className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((s, i) => (
            <li key={s.title} className="rounded-lg bg-white/[0.06] p-5">
              <div className="flex items-center justify-between">
                <span className="font-display text-3xl text-accent">{i + 1}</span>
                <s.icon className="h-5 w-5 text-white/60" aria-hidden />
              </div>
              <h3 className="font-serif mt-3 text-[17px] font-bold">{s.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-white/80">{s.body}</p>
            </li>
          ))}
        </ol>
        <Button asChild variant="outline" className="mt-8 border-white/50 bg-transparent text-white hover:bg-white/10 hover:text-white">
          <Link href="/help">Buying guide and FAQs</Link>
        </Button>
      </div>
    </section>
  )
}

export function SellAndMarketplace({ categories }: { categories: MarketplaceCategory[] }) {
  return (
    <section className="mx-auto grid max-w-7xl gap-4 px-4 py-12 sm:px-6 lg:grid-cols-[2fr_1fr] lg:px-8">
      <div className="rounded-xl border border-border bg-card p-6 sm:p-8">
        <SectionLabel>Selling a horse</SectionLabel>
        <p className="font-serif mt-4 text-2xl font-bold leading-tight tracking-[-0.02em] text-primary sm:text-[28px]">Offer your horse to approved buyers</p>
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
        <div className="mt-6 flex flex-wrap gap-3">
          <Button asChild><Link href="/sell/horse">Enter a horse</Link></Button>
          <Button asChild variant="outline"><Link href="/pricing">Fees</Link></Button>
        </div>
      </div>

      <div className="flex flex-col rounded-xl border border-border bg-card p-6">
        <SectionLabel className="!text-[22px]">Gear and equipment</SectionLabel>
        <p className="mt-3 text-sm text-muted-foreground">Buy and sell sulkies, harness, floats and stable equipment at a fixed price.</p>
        {categories.length > 0 && (
          <ul className="mt-4 divide-y divide-border border-y border-border text-sm">
            {categories.slice(0, 4).map((c) => (
              <li key={c.id}>
                <Link href={c.href} className="flex items-center justify-between py-2.5 text-foreground hover:text-primary">
                  {c.name} <ArrowRight className="h-3.5 w-3.5 text-accent" />
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Link href="/marketplace" className="mt-auto pt-5 text-sm font-semibold text-primary hover:underline">Browse the marketplace →</Link>
      </div>
    </section>
  )
}
