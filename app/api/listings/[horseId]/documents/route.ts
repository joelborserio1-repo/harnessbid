import { NextResponse } from "next/server"
import { sessionFromHeaders } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { addDocument, ListingError, MAX_DOCUMENT_BYTES } from "@/lib/listings"

export const runtime = "nodejs"

export async function POST(request: Request, { params }: { params: Promise<{ horseId: string }> }) {
  const user = await sessionFromHeaders(request.headers)
  if (!user) return NextResponse.json({ error: "Sign in again" }, { status: 401 })
  const { horseId } = await params
  const form = await request.formData().catch(() => null)
  const file = form?.get("file")
  if (!(file instanceof File)) return NextResponse.json({ error: "No file" }, { status: 400 })
  if (file.size > MAX_DOCUMENT_BYTES) return NextResponse.json({ error: "Documents must be under 25 MB" }, { status: 413 })
  try {
    const id = await addDocument(getPool(), user.id, horseId, {
      kind: String(form?.get("kind") ?? "vet_report"),
      title: String(form?.get("title") ?? file.name),
      contentType: file.type,
      data: Buffer.from(await file.arrayBuffer()),
    })
    return NextResponse.json({ id }, { status: 201 })
  } catch (error) {
    if (error instanceof ListingError) return NextResponse.json({ error: error.message }, { status: 422 })
    throw error
  }
}
