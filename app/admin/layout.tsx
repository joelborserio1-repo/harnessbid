import Link from "next/link"
import { PageFrame } from "@/components/static-pages"
import { requireAdmin } from "@/lib/auth/server"

const NAV = [
  ["/admin", "Overview"],
  ["/admin/registrations", "Bidder approvals"],
  ["/admin/listings", "Listing review"],
  ["/admin/sales", "Sales"],
  ["/admin/approvals", "Approvals"],
  ["/admin/settlements", "Settlements"],
  ["/admin/status", "Platform status"],
  ["/admin/audit", "Audit log"],
]

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin()
  return (
    <PageFrame>
      <div className="border-b bg-secondary/40">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-1 px-4 py-2 sm:px-6 lg:px-8">
          <span className="mr-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Admin · {admin.name}</span>
          {NAV.map(([href, label]) => (
            <Link key={href} href={href} className="rounded-md px-3 py-1.5 text-sm font-medium hover:bg-background">
              {label}
            </Link>
          ))}
        </div>
      </div>
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">{children}</div>
    </PageFrame>
  )
}
