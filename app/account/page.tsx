import Link from "next/link"
import { AlertTriangle, Bell, Gavel, Heart, Landmark, ShieldCheck, ShoppingBag, Store, Tag } from "lucide-react"
import { SignOutButton } from "@/components/auth/sign-out-button"
import { PageFrame, PageHero } from "@/components/static-pages"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { myRegistrations } from "@/lib/registrations"
import { mySellerAccount } from "@/lib/sellers"

export const metadata = { title: "Your account | HarnessBid" }

const STATUS: Record<string, { label: string; className: string }> = {
  pending: { label: "Awaiting approval", className: "bg-amber-100 text-amber-900" },
  approved: { label: "Approved", className: "bg-green-100 text-green-900" },
  rejected: { label: "Not approved", className: "bg-red-100 text-red-900" },
  suspended: { label: "Suspended", className: "bg-red-100 text-red-900" },
}

const aud = (cents: number) => `A$${(cents / 100).toLocaleString("en-AU")}`

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ denied?: string }> }) {
  const user = await requireUser("/account")
  const { denied } = await searchParams
  const [regs, seller] = await Promise.all([myRegistrations(getPool(), user.id), mySellerAccount(getPool(), user.id)])

  return (
    <PageFrame>
      <PageHero eyebrow="Your account" title={user.name} description={user.email} />
      <section className="mx-auto grid max-w-6xl gap-6 px-4 py-10 sm:px-6 lg:grid-cols-3 lg:px-8">
        {denied && (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 lg:col-span-3">That page is for HarnessBid staff only.</p>
        )}
        {!user.twoFactorEnabled && (
          <Card className="border-amber-300 bg-amber-50 lg:col-span-3">
            <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 h-5 w-5 text-amber-700" />
                <div>
                  <p className="font-semibold text-amber-900">Set up two-factor to bid</p>
                  <p className="text-sm text-amber-900/80">You need an authenticator app on your account before you can register for a sale.</p>
                </div>
              </div>
              <Button asChild className="bg-accent text-accent-foreground hover:bg-accent/90">
                <Link href="/account/security">Set up now</Link>
              </Button>
            </CardContent>
          </Card>
        )}

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 font-sora text-lg">
              <Gavel className="h-5 w-5 text-accent" /> Sale registrations
            </CardTitle>
          </CardHeader>
          <CardContent>
            {regs.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                You haven&apos;t registered for a sale yet. Find a sale on the{" "}
                <Link href="/sale-events" className="text-primary underline">sale events page</Link> and register to bid.
              </p>
            ) : (
              <ul className="divide-y">
                {regs.map((r) => (
                  <li key={r.saleId} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <Link href={`/sale-events/${r.saleSlug}`} className="font-medium hover:underline">{r.saleName}</Link>
                      <p className="text-sm text-muted-foreground">
                        {r.status === "approved"
                          ? `Bidder ${r.paddleNumber} · limit ${aud(r.limitCents)}`
                          : r.status === "rejected" && r.reviewNote
                            ? `Reason: ${r.reviewNote}`
                            : "HarnessBid will review your registration, usually within one business day."}
                      </p>
                    </div>
                    <Badge className={STATUS[r.status]?.className}>{STATUS[r.status]?.label ?? r.status}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 font-sora text-lg">
              <ShieldCheck className="h-5 w-5 text-accent" /> Security
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p>Two-factor: <strong>{user.twoFactorEnabled ? "on" : "off"}</strong></p>
            <p>Email: <strong>{user.emailVerified ? "confirmed" : "not confirmed yet"}</strong></p>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" size="sm"><Link href="/account/security">Manage two-factor</Link></Button>
              <SignOutButton variant="ghost" />
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 font-sora text-lg">
              <Store className="h-5 w-5 text-accent" /> Selling
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            {seller ? (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p>
                  Selling as <strong>{seller.displayName}</strong>. {seller.horseCount} horse{seller.horseCount === 1 ? "" : "s"} listed.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button asChild variant="outline"><Link href="/dashboard/listings">Your listings</Link></Button>
                  <Button asChild variant="outline"><Link href="/account/sales">Sales</Link></Button>
                  <Button asChild variant="outline"><Link href="/account/payment-details"><Landmark className="mr-1 h-4 w-4" /> Payment details</Link></Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-muted-foreground">Have a horse to sell? Set up a seller profile and submit it for an upcoming sale.</p>
                <Button asChild variant="outline"><Link href="/sell">Start selling</Link></Button>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="grid gap-2 p-5">
            <Button asChild variant="ghost" className="justify-start"><Link href="/watchlist"><Heart className="mr-2 h-4 w-4" /> Watchlist</Link></Button>
            <Button asChild variant="ghost" className="justify-start"><Link href="/account/purchases"><ShoppingBag className="mr-2 h-4 w-4" /> Purchases</Link></Button>
            <Button asChild variant="ghost" className="justify-start"><Link href="/account/offers"><Tag className="mr-2 h-4 w-4" /> Offers</Link></Button>
            <Button asChild variant="ghost" className="justify-start"><Link href="/account/notifications"><Bell className="mr-2 h-4 w-4" /> Notifications</Link></Button>
            {user.role === "admin" && (
              <Button asChild variant="ghost" className="justify-start"><Link href="/admin"><ShieldCheck className="mr-2 h-4 w-4" /> Admin</Link></Button>
            )}
          </CardContent>
        </Card>
      </section>
    </PageFrame>
  )
}
