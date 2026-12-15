/**
 * File storage for listing media and private documents.
 * Local disk in development (STORAGE_DIR, default ./storage); swap for S3/R2 in production
 * by implementing the same three functions.
 *
 * Keys starting with "public/" are served by /api/media. Keys under "private/" are only
 * ever streamed by routes that check access (e.g. vet documents).
 */
import { randomUUID } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"

// The turbopackIgnore hints stop the production build tracing the whole project folder
// into the server bundle (the path is only known at run time).
const ROOT = path.resolve(/*turbopackIgnore: true*/ process.env.STORAGE_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), "storage"))
const KEY_PATTERN = /^(public|private)\/[a-z0-9-]+\/[0-9a-f-]{36}\.[a-z0-9]{2,5}$/

export function isValidKey(key: string): boolean {
  return KEY_PATTERN.test(key)
}

function resolveKey(key: string): string {
  if (!isValidKey(key)) throw new Error("Invalid storage key")
  return path.join(/*turbopackIgnore: true*/ ROOT, key)
}

export async function putFile(visibility: "public" | "private", folder: string, ext: string, data: Buffer): Promise<string> {
  const key = `${visibility}/${folder}/${randomUUID()}.${ext}`
  const file = resolveKey(key)
  await mkdir(/*turbopackIgnore: true*/ path.dirname(file), { recursive: true })
  await writeFile(/*turbopackIgnore: true*/ file, data, { flag: "wx" })
  return key
}

export async function getFile(key: string): Promise<Buffer> {
  return readFile(/*turbopackIgnore: true*/ resolveKey(key))
}

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? ""

/** Public URL for a public media key. */
export function mediaUrl(key: string | null | undefined, fallback = "/placeholder.jpg"): string {
  if (!key) return `${BASE_PATH}${fallback}`
  if (/^https?:\/\//.test(key)) return key
  return `${BASE_PATH}/api/media/${key}`
}
