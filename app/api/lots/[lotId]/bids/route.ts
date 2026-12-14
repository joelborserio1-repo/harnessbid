import { authenticateWithSupabase } from "@/lib/auction/auth"
import { getEnginePool } from "@/lib/auction/db"
import { handlePlaceBid } from "@/lib/auction/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(request: Request, { params }: { params: Promise<{ lotId: string }> }) {
  const { lotId } = await params
  return handlePlaceBid(request, lotId, { pool: getEnginePool(), authenticate: authenticateWithSupabase })
}
