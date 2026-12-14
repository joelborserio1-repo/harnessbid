import Link from "next/link"
import { AlertTriangle, Gavel } from "lucide-react"
import { VendorConfirmForm, VendorDefaultForm } from "@/components/settlement-forms"
import { SettlementStatus } from "@/components/settlement-status"
import { PageFrame, PageHero } from "@/components/static-pages"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { formatAud } from "@/lib/fees"
import { dueLabel, paymentDetailsState, salesFor } from "@/lib/settlements"

export const metadata = { title: "Sales | HarnessBid" }
export const dynamic = "force-dynamic"

const FEE_STATUS: Record<string, string> = { due: "to be invoiced", charged: "paid", waived: "waived", failed: "payment failed" }

export default async function SalesPage() {
  const user = await requireUser("/account/sales")
  const pool = getPool()
  const [sales, details] = await Promise.all([salesFor(pool, user.id), paymentDetailsState(pool, user.id)])

  return (
    <PageFrame>
      <PageHero eyebrow="Your account" title="Sales" description="Horses you've sold, and whether the buyer has paid." />
      <section className="mx-auto max-w-4xl space-y-6 px-4 py-10 sm:px-6 lg:px-8">
        {!details.current && (
          <Card className="border-amber-300 bg-amber-50">
            <CardContent className="flex flex-col gap-3 p-5 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
              <p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> Add the bank account buyers pay into. Without it, a buyer can't pay you.</p>
              <Button asChild size="sm"><Link href="/account/payment-details">Add payment details</Link></Button>
            </CardContent>
          </Card>
        )}
        <Card className="border-primary/20 bg-secondary/50">
          <CardContent className="space-y-2 p-5 text-sm">
            <p className="font-semibold text-primary">How you get paid</p>
            <p>
              The buyer pays you directly within 2 business days of the lot closing. When the money is in your account, confirm it here: only then approve
              the buyer's HarnessWeb transfer. If they don't pay by the due time, report it and we'll suspend their bidding.
            </p>
          </CardContent>
        </Card>

        {sales.length === 0 ? (
          <Card>
            <CardContent className="flex items-center gap-3 p-6 text-sm text-muted-foreground">
              <Gavel className="h-5 w-5" /> No sold lots yet. <Link href="/sell/horse" className="text-primary underline">Enter a horse</Link>
            </CardContent>
          </Card>
        ) : (
          sales.map((s) => {
            const open = s.status === "awaiting_payment" || s.status === "buyer_reported_paid"
            return (
              <Card key={s.lotId}>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
                  <div>
                    <CardTitle className="font-serif text-lg text-primary">
                      <Link href={`/auctions/${s.lotId}`} className="hover:underline">Lot {s.lotNumber}, {s.horseName}</Link>
                    </CardTitle>
                    <p className="text-sm text-muted-foreground">{s.saleName}</p>
                  </div>
                  <SettlementStatus s={s} />
                </CardHeader>
                <CardContent className="space-y-4 text-sm">
                  <dl className="grid gap-3 sm:grid-cols-4">
                    <div><dt className="text-muted-foreground">Sold for</dt><dd className="text-lg font-bold tabular-nums">{formatAud(s.priceCents)}</dd></div>
                    <div><dt className="text-muted-foreground">Payment due</dt><dd className="font-medium">{dueLabel(s.dueAt)}</dd></div>
                    <div>
                      <dt className="text-muted-foreground">Buyer</dt>
                      <dd className="font-medium">
                        {s.buyer.name}{s.buyer.paddle ? ` (bidder ${s.buyer.paddle})` : ""}
                        <br /><a href={`mailto:${s.buyer.email}`} className="font-normal text-primary underline">{s.buyer.email}</a>
                      </dd>
                    </div>
                    <div><dt className="text-muted-foreground">Success fee</dt><dd className="font-medium">{formatAud(s.successFeeCents)} <span className="font-normal text-muted-foreground">incl GST, {FEE_STATUS[s.feeStatus] ?? s.feeStatus}</span></dd></div>
                  </dl>
                  {s.status === "buyer_reported_paid" && <p className="rounded-md border border-blue-300 bg-blue-50 p-3 text-blue-900">The buyer says they've paid. Check your account before you confirm.</p>}
                  {open && (
                    <div className="flex flex-wrap items-start gap-3">
                      <VendorConfirmForm lotId={s.lotId} />
                      {s.overdue && <VendorDefaultForm lotId={s.lotId} />}
                    </div>
                  )}
                  {s.status === "paid" && <p className="text-muted-foreground">Paid. Approve the buyer's HarnessWeb transfer request when it arrives.</p>}
                  {s.status === "defaulted" && <p className="text-muted-foreground">Reported unpaid. HarnessBid staff are reviewing it; the buyer's bidding is suspended.</p>}
                </CardContent>
              </Card>
            )
          })
        )}
      </section>
    </PageFrame>
  )
}
