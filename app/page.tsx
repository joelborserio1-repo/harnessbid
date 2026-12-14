import { Header } from "@/components/header"
import { Footer } from "@/components/footer"
import { HeroSection, HowItWorks, LotsSection, SalesSection, SellAndMarketplace } from "@/components/homepage-sections"
import { getHorseAuctions, getMarketplaceCategories, getSaleEvents } from "@/lib/data/catalogue"

export const dynamic = "force-dynamic"

export default async function HomePage() {
  const [sales, lots, categories] = await Promise.all([getSaleEvents(12), getHorseAuctions(6), getMarketplaceCategories()])
  // Live sales first, then upcoming; finished sales aren't shown on the home page.
  const current = (sales.data ?? [])
    .filter((s) => s.status === "live" || s.status === "scheduled")
    .sort((a, b) => Number(b.status === "live") - Number(a.status === "live"))

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1">
        <HeroSection featured={current[0] ?? null} />
        <SalesSection sales={current.slice(0, 3)} />
        <LotsSection lots={lots.data ?? []} />
        <HowItWorks />
        <SellAndMarketplace categories={categories.data ?? []} />
      </main>
      <Footer />
    </div>
  )
}
