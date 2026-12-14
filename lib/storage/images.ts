/**
 * Photo processing (LST-2): every upload is decoded, auto-rotated, stripped of metadata
 * (including GPS) and re-encoded as WebP no larger than 2000px. Rejects tiny images.
 */
import sharp, { type Metadata } from "sharp"

export const MIN_PHOTO_EDGE = 800
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

export interface ProcessedImage {
  data: Buffer
  width: number
  height: number
}

export async function processPhoto(input: Buffer): Promise<ProcessedImage> {
  if (input.byteLength > MAX_UPLOAD_BYTES) throw new Error("Photo is larger than 20 MB")
  let meta: Metadata
  try {
    meta = await sharp(input).metadata()
  } catch {
    throw new Error("That file isn't a photo we can read (use JPEG, PNG, WebP or HEIC)")
  }
  if (!meta.width || !meta.height) throw new Error("Couldn't read the photo's size")
  if (Math.max(meta.width, meta.height) < MIN_PHOTO_EDGE) {
    throw new Error(`Photos need to be at least ${MIN_PHOTO_EDGE}px on the long edge`)
  }
  const { data, info } = await sharp(input)
    .rotate()
    .resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}
