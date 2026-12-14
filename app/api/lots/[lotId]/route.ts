import { authenticateWithSupabase } from "@/lib/auction/auth"
import { getEnginePool } from "@/lib/auction/db"
import { handleGetLot } from "@/lib/auction/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request, { params }: { params: Promise<{ lotId: string }> }) {
  const { lotId } = await params
  return handleGetLot(request, lotId, { pool: getEnginePool(), authenticate: authenticateWithSupabase })
}
