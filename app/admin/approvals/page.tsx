import Link from "next/link"
import { ApprovalActions } from "@/components/admin/control-room"
import { Badge } from "@/components/ui/badge"
import { requireAdmin } from "@/lib/auth/server"
import { listApprovals, pendingApprovalCount } from "@/lib/control-room"
import { getPool } from "@/lib/db/pool"
import { formatSaleTime } from "@/lib/time"

export const metadata = { title: "Approvals | HarnessBid admin" }
export const dynamic = "force-dynamic"

export default async function ApprovalsPage() {
  const admin = await requireAdmin()
  await pendingApprovalCount(getPool()) // closes requests that lapsed
  const rows = await listApprovals(getPool(), { limit: 100 })
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-sora text-2xl font-semibold">Two-person approvals</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Retracting a bid or voiding a lot after it opens needs one admin to ask and a different admin to approve. Requests lapse after two hours.
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No requests yet.</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((a) => (
            <li key={a.id} className="space-y-2 rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={a.status === "pending" ? "destructive" : "outline"}>{a.status}</Badge>
                <span className="font-semibold">
                  {a.kind === "void_bid" ? `Retract ${a.bidLabel}` : "Void lot"} · Lot {a.lotNumber}, {a.horseName}
                </span>
                <Link href={`/admin/sales/${a.saleId}/live`} className="text-sm text-primary underline">
                  {a.saleName} control room
                </Link>
              </div>
              <p className="text-sm"><span className="text-muted-foreground">Reason:</span> {a.reason}</p>
              <p className="text-xs text-muted-foreground">
                Asked by {a.requestedBy.name}, {formatSaleTime(a.requestedAt)}
                {a.decidedAt ? ` · ${a.status}${a.decidedBy ? ` by ${a.decidedBy}` : ""}, ${formatSaleTime(a.decidedAt)}` : ` · lapses ${formatSaleTime(a.expiresAt)}`}
                {a.decisionNote ? ` · ${a.decisionNote}` : ""}
              </p>
              {a.status === "pending" && <ApprovalActions saleId={a.saleId} approvalId={a.id} mine={a.requestedBy.id === admin.id} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
