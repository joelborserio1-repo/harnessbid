import Link from "next/link"
import { AlertTriangle, Landmark, ShoppingBag } from "lucide-react"
import { BuyerPaidForm } from "@/components/settlement-forms"
import { SettlementStatus } from "@/components/settlement-status"
import { PageFrame, PageHero } from "@/components/static-pages"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { formatAud } from "@/lib/fees"
import { dueLabel, formatBsb, purchasesFor, vendorDetailsForBuyer } from "@/lib/settlements"

export const metadata = { title: "Purchases | HarnessBid" }
export const dynamic = "force-dynamic"

export default async function PurchasesPage() {
  const user = await requireUser("/account/purchases")
  const pool = getPool()
  const purchases = await purchasesFor(pool, user.id)
  const details = new Map(
    await Promise.all(
      purchases
        .filter((p) => p.status === "awaiting_payment" || p.status === "buyer_reported_paid")
        .map(async (p) => [p.lotId, await vendorDetailsForBuyer(pool, user.id, p.lotId)] as const),
    ),
  )

  return (
    <PageFrame>
      <PageHero eyebrow="Your account" title="Purchases" description="Horses you've bought, and how to pay for them." />
      <section className="mx-auto max-w-4xl space-y-6 px-4 py-10 sm:px-6 lg:px-8">
        <Card className="border-primary/20 bg-secondary/50">
          <CardContent className="space-y-2 p-5 text-sm">
            <p className="font-semibold text-primary">How paying works</p>
            <p>
              You pay the vendor directly by bank transfer within 2 business days of the lot closing. HarnessBid doesn't take or hold the money,
              and charges buyers nothing. Once the vendor confirms your payment, start the ownership transfer in HarnessWeb and the vendor approves it.
            </p>
            <p className="text-muted-foreground">
              We only show bank details here, never by email or text. If anyone sends you different details, don't pay: call the vendor first.
            </p>
          </CardContent>
        </Card>

        {purchases.length === 0 ? (
          <Card>
            <CardContent className="flex items-center gap-3 p-6 text-sm text-muted-foreground">
              <ShoppingBag className="h-5 w-5" /> You haven't bought anything yet. <Link href="/sale-events" className="text-primary underline">See the sales</Link>
            </CardContent>
          </Card>
        ) : (
          purchases.map((p) => {
            const d = details.get(p.lotId)
            const open = p.status === "awaiting_payment" || p.status === "buyer_reported_paid"
            return (
              <Card key={p.lotId}>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
                  <div>
                    <CardTitle className="font-serif text-lg text-primary">
                      <Link href={`/auctions/${p.lotId}`} className="hover:underline">Lot {p.lotNumber}, {p.horseName}</Link>
                    </CardTitle>
                    <p className="text-sm text-muted-foreground">{p.saleName}</p>
                  </div>
                  <SettlementStatus s={p} />
                </CardHeader>
                <CardContent className="space-y-4 text-sm">
                  <dl className="grid gap-3 sm:grid-cols-3">
                    <div><dt className="text-muted-foreground">Price</dt><dd className="text-lg font-bold tabular-nums">{formatAud(p.priceCents)}</dd></div>
                    <div><dt className="text-muted-foreground">Pay by</dt><dd className="font-medium">{dueLabel(p.dueAt)}</dd></div>
                    <div><dt className="text-muted-foreground">Vendor</dt><dd className="font-medium">{p.vendor.name}<br /><a href={`mailto:${p.vendor.email}`} className="font-normal text-primary underline">{p.vendor.email}</a></dd></div>
                  </dl>

                  {open && (d ? (
                    <div className="rounded-lg border bg-background p-4">
                      <p className="mb-3 flex items-center gap-2 font-semibold"><Landmark className="h-4 w-4 text-accent" /> Pay the vendor</p>
                      {d.changedRecently && (
                        <p className="mb-3 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> The vendor changed these details in the last 14 days. Call them to check before you pay.
                        </p>
                      )}
                      <dl className="grid gap-2 sm:grid-cols-2">
                        <div><dt className="text-muted-foreground">Account name</dt><dd className="font-medium">{d.accountName}</dd></div>
                        <div><dt className="text-muted-foreground">BSB</dt><dd className="font-mono">{formatBsb(d.bsb)}</dd></div>
                        <div><dt className="text-muted-foreground">Account number</dt><dd className="font-mono">{d.accountNumber}</dd></div>
                        {d.payid && <div><dt className="text-muted-foreground">PayID</dt><dd className="font-mono">{d.payid}</dd></div>}
                        <div><dt className="text-muted-foreground">Amount</dt><dd className="font-mono">{formatAud(p.priceCents)}</dd></div>
                        <div><dt className="text-muted-foreground">Reference</dt><dd className="font-mono">HB LOT {p.lotNumber}</dd></div>
                      </dl>
                      <p className="mt-3 text-xs text-muted-foreground">If the vendor is registered for GST, they'll tell you if GST is added to the price.</p>
                    </div>
                  ) : (
                    <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900">
                      The vendor hasn't added their bank details yet. We've asked them to; you can also contact them at the email above.
                    </p>
                  ))}

                  {p.status === "awaiting_payment" && <BuyerPaidForm lotId={p.lotId} />}
                  {p.status === "buyer_reported_paid" && <p className="text-muted-foreground">You've marked this as paid. Waiting for the vendor to confirm the money has arrived.</p>}
                  {p.status === "paid" && <p className="rounded-md border border-green-300 bg-green-50 p-3 text-green-900">Payment confirmed. Start the ownership transfer in HarnessWeb; the vendor will approve it.</p>}
                  {p.status === "defaulted" && <p className="rounded-md border border-red-300 bg-red-50 p-3 text-red-900">The vendor reported this as unpaid and your bidding is suspended. If you have paid, email support@harnessbid.com with your receipt.</p>}
                </CardContent>
              </Card>
            )
          })
        )}
      </section>
    </PageFrame>
  )
}
