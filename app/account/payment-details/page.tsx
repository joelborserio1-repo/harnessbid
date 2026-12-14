import Link from "next/link"
import { Clock, Landmark, ShieldCheck } from "lucide-react"
import { cancelPaymentDetailsChangeAction } from "@/app/actions/settlements"
import { PaymentDetailsForm } from "@/components/settlement-forms"
import { PageFrame, PageHero } from "@/components/static-pages"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { dueLabel, formatBsb, maskAccount, paymentDetailsState, type PaymentDetails } from "@/lib/settlements"

export const metadata = { title: "Payment details | HarnessBid" }
export const dynamic = "force-dynamic"

function Masked({ d }: { d: PaymentDetails }) {
  return (
    <dl className="grid gap-2 text-sm sm:grid-cols-3">
      <div><dt className="text-muted-foreground">Account name</dt><dd className="font-medium">{d.accountName}</dd></div>
      <div><dt className="text-muted-foreground">BSB</dt><dd className="font-mono">{formatBsb(d.bsb)}</dd></div>
      <div><dt className="text-muted-foreground">Account</dt><dd className="font-mono">{maskAccount(d.accountNumber)}</dd></div>
      {d.payid && <div className="sm:col-span-3"><dt className="text-muted-foreground">PayID</dt><dd className="font-mono">{d.payid}</dd></div>}
    </dl>
  )
}

export default async function PaymentDetailsPage() {
  const user = await requireUser("/account/payment-details")
  const state = await paymentDetailsState(getPool(), user.id)

  return (
    <PageFrame>
      <PageHero eyebrow="Selling" title="Payment details" description="The bank account buyers pay when they win one of your lots." />
      <section className="mx-auto grid max-w-5xl gap-6 px-4 py-10 sm:px-6 lg:grid-cols-3 lg:px-8">
        <div className="space-y-6 lg:col-span-2">
          {state.current && (
            <Card>
              <CardHeader><CardTitle className="flex items-center gap-2 font-sora text-lg"><Landmark className="h-5 w-5 text-accent" /> Current details</CardTitle></CardHeader>
              <CardContent><Masked d={state.current} /></CardContent>
            </Card>
          )}
          {state.pending && state.pendingEffectiveAt && (
            <Card className="border-amber-300 bg-amber-50">
              <CardHeader><CardTitle className="flex items-center gap-2 font-sora text-lg text-amber-900"><Clock className="h-5 w-5" /> Change waiting</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <Masked d={state.pending} />
                <p className="text-sm text-amber-900">These replace your current details {dueLabel(state.pendingEffectiveAt)}. If you didn't make this change, cancel it and contact support.</p>
                <form action={cancelPaymentDetailsChangeAction}>
                  <Button type="submit" variant="outline">Cancel this change</Button>
                </form>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader><CardTitle className="font-sora text-lg">{state.current ? "Change your details" : "Add your details"}</CardTitle></CardHeader>
            <CardContent>
              {user.twoFactorEnabled ? (
                <PaymentDetailsForm hasDetails={Boolean(state.current)} />
              ) : (
                <div className="space-y-3 text-sm">
                  <p>Turn on two-factor sign-in before adding bank details. It stops anyone who gets your password from redirecting your buyers' payments.</p>
                  <Button asChild><Link href="/account/security?next=/account/payment-details">Set up two-factor sign-in</Link></Button>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
        <Card className="h-fit">
          <CardHeader><CardTitle className="flex items-center gap-2 font-sora text-lg"><ShieldCheck className="h-5 w-5 text-accent" /> Who sees this</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>Only the winning buyer of one of your lots, and only until you confirm their payment.</p>
            <p>We never send bank details by email or text, and every view is logged.</p>
            <p>HarnessBid doesn't take or hold sale money: buyers pay you directly.</p>
          </CardContent>
        </Card>
      </section>
    </PageFrame>
  )
}
