import Link from "next/link"
import { Check } from "lucide-react"
import { PageFrame, PageHero } from "@/components/static-pages"
import { Button } from "@/components/ui/button"
import { FEES, formatAud, SUCCESS_FEE_TIERS } from "@/lib/fees"

export const metadata = {
  title: "Fees | HarnessBid",
  description: "HarnessBid fees for classifieds, seller-run auctions and catalogued sales. Buyers pay nothing, and buyers pay vendors directly.",
}

function tierLabel(i: number) {
  const t = SUCCESS_FEE_TIERS[i]
  const from = i === 0 ? null : SUCCESS_FEE_TIERS[i - 1].belowCents
  if (from === null) return `Under ${formatAud(t.belowCents!)}`
  if (t.belowCents === null) return `${formatAud(from)} and over`
  return `${formatAud(from)} to ${formatAud(t.belowCents - 100)}`
}

const PLANS = [
  {
    name: "Classifieds",
    price: "Free",
    note: `until 31 December 2027 for founding members, then ${formatAud(FEES.classifiedsYearCents)} a year`,
    points: ["Unlimited listings for horses, gear, transport and services", `Featured for 14 days: ${formatAud(FEES.featuredCents)}, with Harnesslink homepage and newsletter placement`, `Bump to the top: ${formatAud(FEES.bumpCents)}`],
  },
  {
    name: "Seller-run auction",
    price: formatAud(FEES.sellerAuctionCents),
    note: "per auction, no commission",
    points: ["You set the opening time, close and reserve", "Approved, verified bidders only", "Soft close: a late bid extends the auction"],
  },
  {
    name: "Catalogued sale",
    price: formatAud(FEES.catalogueEntryCents),
    note: "entry (free for founding vendors in the first 12 months), plus a success fee only if the horse sells",
    points: ["Promoted to the Harnesslink audience", "Vet reports shared only with approved bidders", "Nothing to pay if the horse is passed in"],
  },
]

export default function PricingPage() {
  return (
    <PageFrame>
      <PageHero eyebrow="Fees" title="Simple fees. Buyers pay nothing." description="All prices include GST. Buyers pay vendors directly: HarnessBid never takes or holds the sale money." />
      <section className="mx-auto max-w-6xl space-y-10 px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid gap-4 md:grid-cols-3">
          {PLANS.map((p) => (
            <div key={p.name} className="flex flex-col rounded-xl border bg-card p-6">
              <h2 className="font-display text-xl text-primary">{p.name}</h2>
              <p className="mt-4 font-serif text-4xl font-bold text-foreground">{p.price}</p>
              <p className="mt-1 text-sm text-muted-foreground">{p.note}</p>
              <ul className="mt-5 space-y-2 text-sm">
                {p.points.map((pt) => (
                  <li key={pt} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" /> {pt}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-xl border bg-card p-6">
            <h2 className="font-display text-xl text-primary">Catalogued sale success fee</h2>
            <p className="mt-2 text-sm text-muted-foreground">Charged to the vendor only when the horse sells. A flat fee by price band, not a percentage.</p>
            <table className="mt-4 w-full text-sm">
              <tbody className="divide-y">
                {SUCCESS_FEE_TIERS.map((t, i) => (
                  <tr key={i}>
                    <td className="py-2.5">{tierLabel(i)}</td>
                    <td className="py-2.5 text-right font-semibold tabular-nums">{formatAud(t.feeCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-4 text-xs text-muted-foreground">
              Example: a horse that sells for A$15,000 costs the vendor {formatAud(FEES.catalogueEntryCents + SUCCESS_FEE_TIERS[1].feeCents)} in total ({formatAud(FEES.catalogueEntryCents)} entry plus {formatAud(SUCCESS_FEE_TIERS[1].feeCents)}).
            </p>
          </div>
          <div className="rounded-xl border bg-card p-6">
            <h2 className="font-display text-xl text-primary">How payment works</h2>
            <ol className="mt-4 space-y-3 text-sm">
              <li><span className="font-semibold">1. The lot closes.</span> The buyer sees the vendor's bank details in their HarnessBid account. We never send them by email.</li>
              <li><span className="font-semibold">2. The buyer pays the vendor directly</span> by bank transfer within 2 business days.</li>
              <li><span className="font-semibold">3. The vendor confirms the money has arrived,</span> then approves the buyer's HarnessWeb ownership transfer.</li>
              <li><span className="font-semibold">4. If a buyer doesn't pay,</span> the vendor reports it and the buyer's bidding is suspended on every HarnessBid sale.</li>
            </ol>
          </div>
        </div>

        <div className="flex flex-col items-start gap-4 rounded-xl bg-primary p-6 text-white sm:flex-row sm:items-center sm:justify-between sm:p-8">
          <div>
            <h2 className="font-display text-xl">Running sales for an organisation?</h2>
            <p className="mt-1 text-sm text-white/80">Sales companies, clubs and studs can run their own branded sales on HarnessBid.</p>
          </div>
          <Button asChild className="bg-accent text-primary hover:bg-accent/90"><Link href="/enterprise">Enterprise</Link></Button>
        </div>
      </section>
    </PageFrame>
  )
}
