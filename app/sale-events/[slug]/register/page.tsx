import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { RegistrationForm } from "@/components/registration-form"
import { PageFrame, PageHero } from "@/components/static-pages"
import { Card, CardContent } from "@/components/ui/card"
import { requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { myRegistrations, saleVendors } from "@/lib/registrations"

export const metadata = { title: "Register to bid | HarnessBid" }

export default async function RegisterForSalePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const user = await requireUser(`/sale-events/${slug}/register`)
  if (!user.twoFactorEnabled) redirect(`/account/security?next=${encodeURIComponent(`/sale-events/${slug}/register`)}`)

  const pool = getPool()
  const { rows } = await pool.query<{ id: string; slug: string; name: string; conditions: string | null; status: string }>(
    `select id, slug, name, conditions, status from sale_events where slug = $1 and status in ('scheduled', 'live')`,
    [slug],
  )
  const sale = rows[0]
  if (!sale) notFound()
  const existing = (await myRegistrations(pool, user.id)).find((r) => r.saleId === sale.id)

  return (
    <PageFrame>
      <PageHero eyebrow="Register to bid" title={sale.name} description="Tell us your bidding limit and any connections to vendors. You only do this once per sale." />
      <section className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
        <Card>
          <CardContent className="p-6 sm:p-8">
            {existing?.status === "approved" ? (
              <p>
                You&apos;re approved as bidder <strong>{existing.paddleNumber}</strong>.{" "}
                <Link href={`/sale-events/${sale.slug}`} className="text-primary underline">Go to the catalogue</Link>.
              </p>
            ) : existing?.status === "pending" ? (
              <p>
                Your registration is waiting for review. You&apos;ll get an email when it&apos;s approved.{" "}
                <Link href="/account" className="text-primary underline">View your account</Link>.
              </p>
            ) : (
              <RegistrationForm sale={sale} vendors={await saleVendors(pool, sale.id)} />
            )}
          </CardContent>
        </Card>
      </section>
    </PageFrame>
  )
}
