import { HorseForm } from "@/components/listings/horse-form"
import { SellerSetupForm } from "@/components/listings/seller-setup-form"
import { PageFrame, PageHero } from "@/components/static-pages"
import { Card, CardContent } from "@/components/ui/card"
import { requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { mySellerAccount } from "@/lib/sellers"

export const metadata = { title: "Sell a horse | HarnessBid" }

export default async function SellHorsePage() {
  const user = await requireUser("/sell/horse")
  const seller = await mySellerAccount(getPool(), user.id)
  return (
    <PageFrame>
      <PageHero
        eyebrow="Sell a horse"
        title={seller ? "Tell buyers about your horse" : "First, your seller profile"}
        description={
          seller
            ? "Start with the basics. You'll add photos and vet documents next, then submit it for review before it can go into a sale."
            : "Buyers see this name on every horse you sell. You only do this once."
        }
      />
      <section className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
        <Card>
          <CardContent className="p-6 sm:p-8">{seller ? <HorseForm /> : <SellerSetupForm />}</CardContent>
        </Card>
      </section>
    </PageFrame>
  )
}
