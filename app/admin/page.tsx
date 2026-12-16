import Link from "next/link"
import { Card, CardContent } from "@/components/ui/card"
import { pendingApprovalCount } from "@/lib/control-room"
import { getPool } from "@/lib/db/pool"

export const metadata = { title: "Admin | HarnessBid" }
export const dynamic = "force-dynamic"

export default async function AdminHome() {
  const { rows } = await getPool().query<{ pending_regs: number; pending_listings: number; live_lots: number; draft_sales: number }>(
    `select (select count(*) from sale_registrations where status = 'pending')::int as pending_regs,
            (select count(*) from horses where status = 'pending_review')::int as pending_listings,
            (select count(*) from engine_lots where state->>'status' = 'open')::int as live_lots,
            (select count(*) from sale_events where status = 'draft')::int as draft_sales`,
  )
  const c = rows[0]
  const approvals = await pendingApprovalCount(getPool())
  const tiles: Array<[string, number, string]> = [
    ["Bidders waiting for approval", c.pending_regs, "/admin/registrations"],
    ["Listings waiting for review", c.pending_listings, "/admin/listings"],
    ["Lots open now", c.live_lots, "/admin/sales"],
    ["Draft sales", c.draft_sales, "/admin/sales"],
    ["Voids waiting for a second admin", approvals, "/admin/approvals"],
  ]
  return (
    <div>
      <h1 className="font-sora text-2xl font-semibold">Overview</h1>
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {tiles.map(([label, n, href]) => (
          <Link key={label} href={href}>
            <Card className="transition hover:border-accent">
              <CardContent className="p-5">
                <p className="text-3xl font-semibold tabular-nums">{n}</p>
                <p className="mt-1 text-sm text-muted-foreground">{label}</p>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  )
}
