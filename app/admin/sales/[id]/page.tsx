import Link from "next/link"
import { notFound } from "next/navigation"
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react"
import { lotOrderAction } from "@/app/actions/sales"
import { AddLotForm, LotPricesForm, PublishSaleForm, SaleDetailsForm } from "@/components/admin/sale-forms"
import { WithdrawLot } from "@/components/listings/submit-listing"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { getPool } from "@/lib/db/pool"
import { eligibleHorses, getSaleForAdmin } from "@/lib/sales"
import { aud, dateToZonedInput, formatSaleTime } from "@/lib/time"

export const metadata = { title: "Sale | HarnessBid admin" }
export const dynamic = "force-dynamic"

export default async function SaleAdmin({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const sale = await getSaleForAdmin(getPool(), id)
  if (!sale) notFound()
  const draft = sale.status === "draft"
  const horses = draft ? await eligibleHorses(getPool()) : []
  const firstClose = sale.firstCloseAt ? new Date(sale.firstCloseAt).getTime() : null

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/admin/sales" className="text-sm text-muted-foreground hover:underline">← Sales</Link>
        <h1 className="w-full font-sora text-2xl font-semibold">{sale.name}</h1>
        <Badge variant="outline">{sale.status}</Badge>
        {!draft && <Link href={`/sale-events/${sale.slug}`} className="text-sm text-primary underline">View public catalogue</Link>}
        {!draft && (
          <Link href={`/admin/sales/${sale.id}/live`} className="rounded-md bg-accent px-3 py-1.5 text-sm font-semibold text-accent-foreground hover:bg-accent/90">
            Open live control room
          </Link>
        )}
      </div>

      <Card>
        <CardHeader><CardTitle className="font-sora text-lg">Lots ({sale.lots.length})</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr><th className="py-2 pr-3">Lot</th><th className="pr-3">Horse</th><th className="pr-3">Vendor</th><th className="pr-3">{draft ? "Opening / reserve (A$)" : "Opening / reserve"}</th><th className="pr-3">Closes</th><th className="pr-3">Status</th><th /></tr>
              </thead>
              <tbody className="divide-y">
                {sale.lots.map((l, i) => {
                  const closes = l.state?.closesAt ?? (firstClose !== null ? firstClose + i * sale.closeGapSeconds * 1000 : null)
                  return (
                    <tr key={l.id} className="align-middle">
                      <td className="py-2 pr-3 font-semibold">{l.lotNumber}</td>
                      <td className="pr-3">{l.horseName}</td>
                      <td className="pr-3 text-muted-foreground">{l.seller}</td>
                      <td className="pr-3">
                        {draft ? <LotPricesForm saleId={sale.id} lotId={l.id} startCents={l.startCents} reserveCents={l.reserveCents} /> : `${aud(l.startCents)} / ${l.reserveCents ? aud(l.reserveCents) : "none"}`}
                      </td>
                      <td className="pr-3 whitespace-nowrap">{formatSaleTime(closes)}</td>
                      <td className="pr-3">
                        {l.status === "withdrawn" ? <span title={l.withdrawnReason ?? ""}>withdrawn</span> : l.state ? `${l.state.status}${l.state.outcome ? ` (${l.state.outcome.replace("_", " ")})` : ""}${l.state.bidCount ? ` · ${l.state.bidCount} bids` : ""}` : "draft"}
                      </td>
                      <td className="whitespace-nowrap">
                        {draft && (
                          <form action={lotOrderAction} className="flex gap-1">
                            <input type="hidden" name="saleId" value={sale.id} />
                            <input type="hidden" name="lotId" value={l.id} />
                            <Button size="icon" variant="ghost" name="op" value="up" disabled={i === 0} className="h-8 w-8" title="Move up"><ArrowUp className="h-4 w-4" /></Button>
                            <Button size="icon" variant="ghost" name="op" value="down" disabled={i === sale.lots.length - 1} className="h-8 w-8" title="Move down"><ArrowDown className="h-4 w-4" /></Button>
                            <Button size="icon" variant="ghost" name="op" value="remove" className="h-8 w-8" title="Remove"><Trash2 className="h-4 w-4" /></Button>
                          </form>
                        )}
                        {!draft && l.status !== "withdrawn" && l.state?.status === "scheduled" && <WithdrawLot lotId={l.id} />}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {draft && <AddLotForm saleId={sale.id} horses={horses} />}
        </CardContent>
      </Card>

      {draft && (
        <Card className="border-accent/50">
          <CardHeader><CardTitle className="font-sora text-lg">Publish</CardTitle></CardHeader>
          <CardContent><PublishSaleForm saleId={sale.id} lotCount={sale.lots.length} /></CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle className="font-sora text-lg">Details</CardTitle></CardHeader>
        <CardContent>
          <SaleDetailsForm
            disabled={!draft}
            sale={{
              id: sale.id,
              name: sale.name,
              description: sale.description,
              opensAt: dateToZonedInput(sale.opensAt),
              firstCloseAt: dateToZonedInput(sale.firstCloseAt),
              closeGapMinutes: sale.closeGapSeconds / 60,
              softCloseMinutes: sale.softCloseSeconds / 60,
              conditions: sale.conditions,
            }}
          />
        </CardContent>
      </Card>
    </div>
  )
}
