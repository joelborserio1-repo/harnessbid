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

const ROOT = path.resolve(process.env.STORAGE_DIR ?? path.join(process.cwd(), "storage"))
const KEY_PATTERN = /^(public|private)\/[a-z0-9-]+\/[0-9a-f-]{36}\.[a-z0-9]{2,5}$/

export function isValidKey(key: string): boolean {
  return KEY_PATTERN.test(key)
}

function resolveKey(key: string): string {
  if (!isValidKey(key)) throw new Error("Invalid storage key")
  return path.join(ROOT, key)
}

export async function putFile(visibility: "public" | "private", folder: string, ext: string, data: Buffer): Promise<string> {
  const key = `${visibility}/${folder}/${randomUUID()}.${ext}`
  const file = resolveKey(key)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, data, { flag: "wx" })
  return key
}

export async function getFile(key: string): Promise<Buffer> {
  return readFile(resolveKey(key))
}

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? ""

/** Public URL for a public media key. */
export function mediaUrl(key: string | null | undefined, fallback = "/placeholder.jpg"): string {
  if (!key) return `${BASE_PATH}${fallback}`
  if (/^https?:\/\//.test(key)) return key
  return `${BASE_PATH}/api/media/${key}`
}
