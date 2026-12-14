import { getFile, isValidKey } from "@/lib/storage"

export const runtime = "nodejs"

const TYPES: Record<string, string> = { webp: "image/webp", jpg: "image/jpeg", png: "image/png", mp4: "video/mp4" }

export async function GET(_request: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const key = (await params).key.join("/")
  // Only public media is served here; private documents go through access-checked routes.
  if (!key.startsWith("public/") || !isValidKey(key)) return new Response("Not found", { status: 404 })
  try {
    const data = await getFile(key)
    const ext = key.split(".").pop() ?? ""
    return new Response(new Uint8Array(data), {
      headers: {
        "content-type": TYPES[ext] ?? "application/octet-stream",
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    })
  } catch {
    return new Response("Not found", { status: 404 })
  }
}
