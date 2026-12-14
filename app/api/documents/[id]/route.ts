import { sessionFromHeaders } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { openDocument } from "@/lib/listings"
import { getFile } from "@/lib/storage"

export const runtime = "nodejs"

/** Vet and x-ray documents (LST-4): access-checked and logged on every view. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionFromHeaders(request.headers)
  if (!user) return new Response("Sign in to view veterinary documents", { status: 401 })
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 })
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null
  const doc = await openDocument(getPool(), id, user.id, ip)
  if (!doc) return new Response("Only bidders approved for this sale can view this document", { status: 403 })
  const data = await getFile(doc.key)
  return new Response(new Uint8Array(data), {
    headers: {
      "content-type": doc.contentType,
      "content-disposition": `inline; filename="${doc.title.replace(/[^\w .-]/g, "")}.${doc.key.split(".").pop()}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  })
}
