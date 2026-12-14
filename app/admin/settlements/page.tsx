import Link from "next/link"
import { adminFeeStatusAction, adminLiftSuspensionAction } from "@/app/actions/settlements"
import { SettlementStatus } from "@/components/settlement-status"
import { Button } from "@/components/ui/button"
import { getPool } from "@/lib/db/pool"
import { formatAud } from "@/lib/fees"
import { allSettlements, dueLabel } from "@/lib/settlements"

export const metadata = { title: "Settlements | HarnessBid admin" }
export const dynamic = "force-dynamic"

export default async function AdminSettlementsPage() {
  const rows = await allSettlements(getPool())
  const owed = rows.filter((r) => r.feeStatus === "due" && r.status !== "defaulted" && r.status !== "cancelled").reduce((n, r) => n + r.successFeeCents, 0)

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-serif text-3xl font-bold text-primary">Settlements</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Buyers pay vendors directly; this tracks each sold lot and HarnessBid's success fee. Card billing isn't connected yet, so mark fees as paid once invoiced and paid.
          Success fees still to collect: <span className="font-semibold text-foreground">{formatAud(owed)}</span>.
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No sold lots yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm">
            <thead className="border-b bg-secondary/50 text-left text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Lot</th>
                <th className="px-4 py-3">Price</th>
                <th className="px-4 py-3">Buyer</th>
                <th className="px-4 py-3">Vendor</th>
                <th className="px-4 py-3">Due</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Fee</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((r) => (
                <tr key={r.lotId} className="align-top">
                  <td className="px-4 py-3">
                    <Link href={`/auctions/${r.lotId}`} className="font-medium text-primary hover:underline">Lot {r.lotNumber}, {r.horseName}</Link>
                    <div className="text-xs text-muted-foreground">{r.saleName}</div>
                  </td>
                  <td className="px-4 py-3 tabular-nums">{formatAud(r.priceCents)}</td>
                  <td className="px-4 py-3">
                    {r.buyer.name}
                    <div className="text-xs text-muted-foreground">{r.buyer.email}</div>
                    {r.buyer.suspended && (
                      <form action={adminLiftSuspensionAction} className="mt-2">
                        <input type="hidden" name="userId" value={r.buyer.id} />
                        <Button type="submit" size="sm" variant="outline">Lift suspension</Button>
                      </form>
                    )}
                  </td>
                  <td className="px-4 py-3">{r.vendor.name}<div className="text-xs text-muted-foreground">{r.vendor.email}</div></td>
                  <td className="px-4 py-3 whitespace-nowrap">{dueLabel(r.dueAt)}</td>
                  <td className="px-4 py-3"><SettlementStatus s={r} /></td>
                  <td className="px-4 py-3">
                    <div className="tabular-nums">{formatAud(r.successFeeCents)}</div>
                    <div className="text-xs text-muted-foreground">{r.feeStatus}</div>
                    <form action={adminFeeStatusAction} className="mt-2 flex gap-1">
                      <input type="hidden" name="lotId" value={r.lotId} />
                      {r.feeStatus !== "charged" && <Button type="submit" name="status" value="charged" size="sm" variant="outline">Paid</Button>}
                      {r.feeStatus !== "waived" && <Button type="submit" name="status" value="waived" size="sm" variant="ghost">Waive</Button>}
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
