import { ListingReview } from "@/components/admin/listing-review"
import { getPool } from "@/lib/db/pool"
import { pendingListings } from "@/lib/listings"

export const metadata = { title: "Listing review | HarnessBid admin" }
export const dynamic = "force-dynamic"

export default async function ListingQueue() {
  const items = await pendingListings(getPool())
  return (
    <div>
      <h1 className="font-sora text-2xl font-semibold">Listing review</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Check photos show the horse clearly, the pedigree and record are plausible, and the description makes no claims we can&apos;t stand behind. Approving publishes
        the listing and verifies a new seller.
      </p>
      <div className="mt-6 space-y-4">
        {items.length === 0 ? <p className="text-sm text-muted-foreground">Nothing waiting for review.</p> : items.map((h) => <ListingReview key={h.id} horse={h} />)}
      </div>
    </div>
  )
}
