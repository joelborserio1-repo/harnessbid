import { RegistrationReview } from "@/components/admin/registration-review"
import { getPool } from "@/lib/db/pool"
import { pendingRegistrations } from "@/lib/registrations"

export const metadata = { title: "Bidder approvals | HarnessBid admin" }
export const dynamic = "force-dynamic"

export default async function RegistrationsQueue() {
  const regs = await pendingRegistrations(getPool())
  return (
    <div>
      <h1 className="font-sora text-2xl font-semibold">Bidder approvals</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Check identity and declared connections, then set the bidder&apos;s limit. Approving assigns a bidder number and emails the bidder. You can&apos;t
        approve your own registration.
      </p>
      <div className="mt-6 space-y-4">
        {regs.length === 0 ? <p className="text-sm text-muted-foreground">Nobody is waiting for approval.</p> : regs.map((r) => <RegistrationReview key={r.id} reg={r} />)}
      </div>
    </div>
  )
}
