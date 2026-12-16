import Link from "next/link"
import { SaleDetailsForm } from "@/components/admin/sale-forms"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { getPool } from "@/lib/db/pool"
import { listSales } from "@/lib/sales"
import { formatSaleTime } from "@/lib/time"

export const metadata = { title: "Sales | HarnessBid admin" }
export const dynamic = "force-dynamic"

export default async function SalesAdmin() {
  const sales = await listSales(getPool())
  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-sora text-2xl font-semibold">Sales</h1>
        <div className="mt-4 divide-y rounded-lg border bg-card">
          {sales.length === 0 && <p className="p-4 text-sm text-muted-foreground">No sales yet.</p>}
          {sales.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center gap-3 p-4 hover:bg-secondary/40">
              <Link href={`/admin/sales/${s.id}`} className="flex flex-1 flex-wrap items-center gap-3">
                <span className="font-medium">{s.name}</span>
                <Badge variant="outline">{s.status}</Badge>
                <span className="text-sm text-muted-foreground">{s.lots} lots · opens {formatSaleTime(s.opensAt)}</span>
              </Link>
              {(s.status === "live" || s.status === "scheduled") && (
                <Link href={`/admin/sales/${s.id}/live`} className="text-sm font-semibold text-primary underline">
                  Control room
                </Link>
              )}
            </div>
          ))}
        </div>
      </div>
      <Card>
        <CardHeader><CardTitle className="font-sora text-lg">New sale</CardTitle></CardHeader>
        <CardContent><SaleDetailsForm /></CardContent>
      </Card>
    </div>
  )
}
