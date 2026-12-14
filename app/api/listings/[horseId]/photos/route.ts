import { NextResponse } from "next/server"
import { sessionFromHeaders } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { addPhoto, ListingError, MAX_PHOTOS } from "@/lib/listings"
import { MAX_UPLOAD_BYTES } from "@/lib/storage/images"

export const runtime = "nodejs"

/** One photo per request, so phones can upload a batch with progress and retry single failures. */
export async function POST(request: Request, { params }: { params: Promise<{ horseId: string }> }) {
  const user = await sessionFromHeaders(request.headers)
  if (!user) return NextResponse.json({ error: "Sign in again" }, { status: 401 })
  const { horseId } = await params
  const form = await request.formData().catch(() => null)
  const file = form?.get("file")
  if (!(file instanceof File)) return NextResponse.json({ error: "No file" }, { status: 400 })
  if (file.size > MAX_UPLOAD_BYTES) return NextResponse.json({ error: "Photo is larger than 20 MB" }, { status: 413 })
  try {
    const photo = await addPhoto(getPool(), user.id, horseId, Buffer.from(await file.arrayBuffer()))
    return NextResponse.json(photo, { status: 201 })
  } catch (error) {
    if (error instanceof ListingError) return NextResponse.json({ error: error.message, max: MAX_PHOTOS }, { status: 422 })
    throw error
  }
}
