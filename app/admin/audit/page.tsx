import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { auditEntries } from "@/lib/control-room"
import { getPool } from "@/lib/db/pool"
import { formatSaleTime } from "@/lib/time"

export const metadata = { title: "Audit log | HarnessBid admin" }
export const dynamic = "force-dynamic"

export default async function AuditLogPage({ searchParams }: { searchParams: Promise<{ action?: string; target?: string }> }) {
  const { action = "", target = "" } = await searchParams
  const rows = await auditEntries(getPool(), { action, target, limit: 300 })
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-sora text-2xl font-semibold">Admin audit log</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Every admin and vendor action that matters, newest first. Entries can&apos;t be edited from the app. Bids and lot changes are also in each lot&apos;s hash-chained event log.
        </p>
      </div>
      <form className="flex flex-wrap gap-2">
        <Input name="action" defaultValue={action} placeholder="Action starts with, e.g. lot. or approval." className="w-72" />
        <Input name="target" defaultValue={target} placeholder="Target id (lot, sale, user…)" className="w-80" />
        <Button type="submit" variant="outline">Filter</Button>
      </form>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing matches.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm">
            <thead className="border-b bg-secondary/50 text-left text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-4 py-3">When</th>
                <th className="px-4 py-3">Who</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Target</th>
                <th className="px-4 py-3">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((r) => (
                <tr key={r.id} className="align-top">
                  <td className="whitespace-nowrap px-4 py-2">{formatSaleTime(r.at)}</td>
                  <td className="px-4 py-2">{r.actor ?? "system"}</td>
                  <td className="px-4 py-2 font-mono text-xs">{r.action}</td>
                  <td className="px-4 py-2 font-mono text-xs">
                    {r.targetType}:{" "}
                    <a href={`/admin/audit?target=${encodeURIComponent(r.targetId)}`} className="underline">{r.targetId.slice(0, 8)}</a>
                  </td>
                  <td className="max-w-md break-words px-4 py-2 font-mono text-xs text-muted-foreground">{JSON.stringify(r.detail)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
