import Link from "next/link"
import { notFound } from "next/navigation"
import { AnnounceForm, ApprovalActions, AutoRefresh, Countdown, LotControls, SaleControls, VoidRequest } from "@/components/admin/control-room"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { requireAdmin } from "@/lib/auth/server"
import { type ApprovalView, type ControlLot, controlRoom } from "@/lib/control-room"
import { getPool } from "@/lib/db/pool"
import { aud, formatSaleTime } from "@/lib/time"

export const metadata = { title: "Control room | HarnessBid admin" }
export const dynamic = "force-dynamic"

const STATUS_STYLE: Record<string, string> = {
  open: "bg-green-600 text-white",
  paused: "bg-amber-500 text-white",
  scheduled: "bg-secondary text-foreground",
  closed: "bg-muted text-muted-foreground",
  withdrawn: "bg-muted text-muted-foreground line-through",
}

export default async function ControlRoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const admin = await requireAdmin()
  const room = await controlRoom(getPool(), id)
  if (!room) notFound()
  const { sale, lots, approvals, announcements, serverNow } = room
  const pending = approvals.filter((a) => a.status === "pending")
  const decided = approvals.filter((a) => a.status !== "pending").slice(0, 10)
  const counts = lots.reduce<Record<string, number>>((acc, l) => {
    const s = l.state?.status ?? "draft"
    acc[s] = (acc[s] ?? 0) + 1
    return acc
  }, {})

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href={`/admin/sales/${sale.id}`} className="text-sm text-muted-foreground hover:underline">
            ← {sale.name}
          </Link>
          <h1 className="font-sora text-2xl font-semibold">Live control room</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {sale.status} · {counts.open ?? 0} open · {counts.paused ?? 0} paused · {counts.scheduled ?? 0} scheduled · {counts.closed ?? 0} closed
            {counts.withdrawn ? ` · ${counts.withdrawn} withdrawn` : ""}
          </p>
        </div>
        <AutoRefresh serverNow={serverNow} />
      </div>

      {sale.status === "draft" && (
        <p className="rounded-md border bg-secondary/50 px-4 py-3 text-sm">This sale isn&apos;t published yet, so there&apos;s nothing to control. Publish it from the sale page first.</p>
      )}

      {pending.length > 0 && (
        <Card className="border-destructive/50">
          <CardHeader>
            <CardTitle className="font-sora text-lg">Waiting for a second approver ({pending.length})</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-2">
            {pending.map((a) => (
              <ApprovalCard key={a.id} a={a} saleId={sale.id} viewerId={admin.id} />
            ))}
          </CardContent>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="font-sora text-lg">Whole sale</CardTitle>
          </CardHeader>
          <CardContent>
            <SaleControls saleId={sale.id} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="font-sora text-lg">Message all bidders</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <AnnounceForm saleId={sale.id} />
            {announcements.length > 0 && (
              <ul className="space-y-1 border-t pt-3 text-sm">
                {announcements.map((m) => (
                  <li key={m.id}>
                    <span className="text-xs text-muted-foreground">{formatSaleTime(m.createdAt)} · {m.by}: </span>
                    {m.body}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="space-y-4">
        {lots.map((lot) => (
          <LotPanel key={lot.id} lot={lot} saleId={sale.id} serverNow={serverNow} />
        ))}
      </div>

      {decided.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="font-sora text-lg">Recent decisions</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {decided.map((a) => (
                <li key={a.id} className="py-2">
                  <Badge variant="outline" className="mr-2">{a.status}</Badge>
                  {describe(a)} · asked by {a.requestedBy.name}
                  {a.decidedBy ? `, ${a.status} by ${a.decidedBy}` : ""}
                  {a.decisionNote ? ` (${a.decisionNote})` : ""}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <p className="text-xs text-muted-foreground">
        Every command here is recorded with its reason in the <Link href="/admin/audit" className="underline">audit log</Link>, and in the lot&apos;s hash-chained event log.
      </p>
    </div>
  )
}

function describe(a: ApprovalView) {
  return a.kind === "void_bid" ? `Retract ${a.bidLabel} on Lot ${a.lotNumber}, ${a.horseName}` : `Void Lot ${a.lotNumber}, ${a.horseName}`
}

function ApprovalCard({ a, saleId, viewerId }: { a: ApprovalView; saleId: string; viewerId: string }) {
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <p className="text-sm font-semibold">{describe(a)}</p>
      <p className="text-sm">
        <span className="text-muted-foreground">Reason:</span> {a.reason}
      </p>
      <p className="text-xs text-muted-foreground">
        Asked by {a.requestedBy.name} at {formatSaleTime(a.requestedAt)} · lapses {formatSaleTime(a.expiresAt)}
      </p>
      <ApprovalActions saleId={saleId} approvalId={a.id} mine={a.requestedBy.id === viewerId} />
    </div>
  )
}

function LotPanel({ lot, saleId, serverNow }: { lot: ControlLot; saleId: string; serverNow: number }) {
  const s = lot.state
  const status = s?.status ?? "draft"
  const canVoidLot = status === "open" || status === "paused" || status === "closed"
  const canRetract = status === "open" || status === "paused"
  return (
    <Card>
      <CardContent className="grid gap-4 p-4 lg:grid-cols-[1.2fr_1fr_1.3fr]">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-sora text-lg font-semibold">Lot {lot.lotNumber}</span>
            <span className={`rounded px-2 py-0.5 text-xs font-semibold uppercase ${STATUS_STYLE[status] ?? ""}`}>{status}</span>
            {s?.outcome && <Badge variant="outline">{s.outcome.replace("_", " ")}</Badge>}
          </div>
          <p className="font-medium">{lot.horseName}</p>
          <p className="text-xs text-muted-foreground">Vendor: {lot.vendorName}</p>
          {lot.pausedByPlatform && <p className="text-xs font-medium text-amber-700">Paused by the platform watchdog: it resumes by itself when checks pass.</p>}
          {status === "paused" && !lot.pausedByPlatform && <p className="text-xs font-medium text-amber-700">Paused by staff.</p>}
        </div>

        <div className="space-y-1 text-sm">
          <p>
            <span className="text-muted-foreground">Price </span>
            <span className="text-lg font-semibold tabular-nums">{s?.priceCents ? aud(s.priceCents) : "No bids"}</span>
          </p>
          <p className="text-muted-foreground">
            Reserve {lot.reserveCents ? aud(lot.reserveCents) : "none"}
            {lot.view?.reserveMet === true && <span className="ml-1 font-medium text-green-700">· met</span>}
            {lot.view?.reserveMet === false && <span className="ml-1">· not met</span>}
          </p>
          <p className="text-muted-foreground">
            Leader {lot.leader ? `${lot.leader.name}${lot.leader.paddle ? ` (paddle ${lot.leader.paddle})` : ""}` : "–"} · {s?.bidCount ?? 0} bids
          </p>
          {s && (status === "open" || status === "paused" || status === "scheduled") && (
            <p>
              <span className="text-muted-foreground">{status === "scheduled" ? "Closes " : "Closes in "}</span>
              {status === "scheduled" ? formatSaleTime(s.closesAt) : <Countdown closesAt={s.closesAt} serverNow={serverNow} pausedAt={status === "paused" ? s.pausedAt : null} />}
            </p>
          )}
          {canVoidLot && <VoidRequest saleId={saleId} lotId={lot.id} kind="void_lot" label={status === "closed" ? "Void this result…" : "Void this lot…"} />}
        </div>

        <div className="space-y-3">
          <LotControls saleId={saleId} lotId={lot.id} status={status} />
          {lot.bids.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Latest bids</p>
              <ul className="space-y-1 text-sm">
                {lot.bids.map((b) => (
                  <li key={b.seq} className={b.voided ? "text-muted-foreground line-through" : ""}>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span>
                        #{b.seq} · {b.bidderName}
                        {b.paddle ? ` (${b.paddle})` : ""}
                      </span>
                      <span className="tabular-nums">{aud(b.priceCents)}</span>
                    </div>
                    {b.voided ? (
                      <span className="text-xs no-underline">retracted</span>
                    ) : (
                      canRetract && <VoidRequest saleId={saleId} lotId={lot.id} kind="void_bid" bidSeq={b.seq} label="Retract…" />
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
