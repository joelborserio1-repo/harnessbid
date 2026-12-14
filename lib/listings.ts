/**
 * Vendor horse listings (LST-1, LST-2, LST-4) and the moderation queue (LST-5).
 * Pedigree auto-fill from HRA data waits on the Phase 1 data licence; fields are entered by hand.
 */
import type { Pool } from "pg"
import { audit, notify } from "@/lib/notify/notifications"
import { mySellerAccount, uniqueSlug } from "@/lib/sellers"
import { putFile } from "@/lib/storage"
import { processPhoto } from "@/lib/storage/images"

export class ListingError extends Error {}

/** Minimum media standard per lot (LST-2). */
export const MIN_PHOTOS = 3
export const MAX_PHOTOS = 24
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024

export const SEXES = ["colt", "filly", "gelding", "mare", "stallion"] as const

export interface HorseInput {
  name: string
  microchip?: string | null
  sex: string
  foaledYear?: number | null
  colour?: string | null
  sire?: string | null
  dam?: string | null
  damSire?: string | null
  bestMile?: string | null
  raceRecord?: string | null
  description?: string | null
  locationText?: string | null
  categorySlug?: string | null
}

function clean(v: string | null | undefined) {
  const t = v?.trim()
  return t ? t : null
}

function validate(input: HorseInput) {
  if (!input.name?.trim()) throw new ListingError("Enter the horse's name")
  if (!SEXES.includes(input.sex as (typeof SEXES)[number])) throw new ListingError("Choose the horse's sex")
  const year = new Date().getFullYear()
  if (input.foaledYear != null && (!Number.isInteger(input.foaledYear) || input.foaledYear < 1995 || input.foaledYear > year)) {
    throw new ListingError(`Year foaled must be between 1995 and ${year}`)
  }
  if (input.microchip && !/^[0-9A-Za-z]{9,16}$/.test(input.microchip.trim())) throw new ListingError("Microchip numbers are 9 to 16 letters or digits")
}

export interface VendorHorse {
  id: string
  slug: string
  name: string
  sex: string
  foaledYear: number | null
  colour: string | null
  sire: string | null
  dam: string | null
  damSire: string | null
  microchip: string | null
  bestMile: string | null
  raceRecord: string | null
  description: string | null
  locationText: string | null
  categorySlug: string | null
  status: string
  moderationNote: string | null
  photos: Array<{ id: string; key: string; isPrimary: boolean; width: number | null; height: number | null }>
  documents: Array<{ id: string; title: string; kind: string }>
  sale: { name: string; slug: string; lotNumber: number; lotId: string; saleStatus: string; lotState: string | null } | null
}

async function ownedHorse(pool: Pool, horseId: string, userId: string) {
  const { rows } = await pool.query<{ id: string; status: string; name: string }>(
    `select h.id, h.status, h.name from horses h join seller_accounts s on s.id = h.seller_account_id
      where h.id = $1 and s.owner_user_id = $2`,
    [horseId, userId],
  )
  if (!rows[0]) throw new ListingError("Listing not found")
  return rows[0]
}

function assertEditable(status: string) {
  if (!["draft", "rejected", "pending_review"].includes(status)) {
    throw new ListingError("This listing is published; contact HarnessBid to change it")
  }
}

export async function createHorse(pool: Pool, userId: string, input: HorseInput): Promise<string> {
  validate(input)
  const seller = await mySellerAccount(pool, userId)
  if (!seller) throw new ListingError("Set up your seller profile first")
  const slug = await uniqueSlug(pool, "horses", input.name)
  const { rows } = await pool.query<{ id: string }>(
    `insert into horses (seller_account_id, slug, name, microchip, sex, foaled_year, colour, sire, dam, dam_sire, best_mile,
                         race_record, description, location_text, category_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, (select id from categories where slug = $15))
     returning id`,
    [seller.id, slug, input.name.trim(), clean(input.microchip), input.sex, input.foaledYear ?? null, clean(input.colour), clean(input.sire),
     clean(input.dam), clean(input.damSire), clean(input.bestMile), clean(input.raceRecord), clean(input.description),
     clean(input.locationText), input.categorySlug ?? null],
  )
  await audit(pool, { actorId: userId, action: "listing.create", targetType: "horse", targetId: rows[0].id })
  return rows[0].id
}

export async function updateHorse(pool: Pool, userId: string, horseId: string, input: HorseInput): Promise<void> {
  validate(input)
  const horse = await ownedHorse(pool, horseId, userId)
  assertEditable(horse.status)
  await pool.query(
    `update horses set name = $2, microchip = $3, sex = $4, foaled_year = $5, colour = $6, sire = $7, dam = $8, dam_sire = $9,
            best_mile = $10, race_record = $11, description = $12, location_text = $13,
            category_id = (select id from categories where slug = $14),
            status = case when status = 'rejected' then 'draft' else status end
      where id = $1`,
    [horseId, input.name.trim(), clean(input.microchip), input.sex, input.foaledYear ?? null, clean(input.colour), clean(input.sire),
     clean(input.dam), clean(input.damSire), clean(input.bestMile), clean(input.raceRecord), clean(input.description),
     clean(input.locationText), input.categorySlug ?? null],
  )
}

export async function addPhoto(pool: Pool, userId: string, horseId: string, file: Buffer): Promise<{ id: string; key: string }> {
  const horse = await ownedHorse(pool, horseId, userId)
  assertEditable(horse.status)
  const { rows: count } = await pool.query<{ n: number }>(`select count(*)::int as n from horse_media where horse_id = $1`, [horseId])
  if (count[0].n >= MAX_PHOTOS) throw new ListingError(`Up to ${MAX_PHOTOS} photos per horse`)
  let processed
  try {
    processed = await processPhoto(file)
  } catch (error) {
    throw new ListingError((error as Error).message)
  }
  const key = await putFile("public", "horses", "webp", processed.data)
  const { rows } = await pool.query<{ id: string }>(
    `insert into horse_media (horse_id, storage_key, width, height, position, is_primary)
     values ($1, $2, $3, $4, $5, $5 = 0) returning id`,
    [horseId, key, processed.width, processed.height, count[0].n],
  )
  return { id: rows[0].id, key }
}

export async function removePhoto(pool: Pool, userId: string, horseId: string, photoId: string) {
  const horse = await ownedHorse(pool, horseId, userId)
  assertEditable(horse.status)
  const { rows } = await pool.query<{ is_primary: boolean }>(`delete from horse_media where id = $1 and horse_id = $2 returning is_primary`, [photoId, horseId])
  if (rows[0]?.is_primary) {
    await pool.query(
      `update horse_media set is_primary = true where id = (select id from horse_media where horse_id = $1 order by position limit 1)`,
      [horseId],
    )
  }
}

export async function setPrimaryPhoto(pool: Pool, userId: string, horseId: string, photoId: string) {
  await ownedHorse(pool, horseId, userId)
  await pool.query(`update horse_media set is_primary = (id = $2) where horse_id = $1`, [horseId, photoId])
}

const DOC_TYPES: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" }

export async function addDocument(
  pool: Pool,
  userId: string,
  horseId: string,
  doc: { kind: string; title: string; contentType: string; data: Buffer },
) {
  await ownedHorse(pool, horseId, userId)
  if (!["vet_report", "xray", "other"].includes(doc.kind)) throw new ListingError("Choose the document type")
  const ext = DOC_TYPES[doc.contentType]
  if (!ext) throw new ListingError("Documents must be PDF, JPEG or PNG")
  if (doc.data.byteLength > MAX_DOCUMENT_BYTES) throw new ListingError("Documents must be under 25 MB")
  if (ext === "pdf" && doc.data.subarray(0, 5).toString() !== "%PDF-") throw new ListingError("That file isn't a valid PDF")
  const key = await putFile("private", "documents", ext, doc.data)
  const { rows } = await pool.query<{ id: string }>(
    `insert into horse_documents (horse_id, kind, title, storage_key, content_type, uploaded_by) values ($1, $2, $3, $4, $5, $6) returning id`,
    [horseId, doc.kind, doc.title.trim() || "Veterinary report", key, doc.contentType, userId],
  )
  await audit(pool, { actorId: userId, action: "document.upload", targetType: "horse", targetId: horseId, detail: { documentId: rows[0].id } })
  return rows[0].id
}

export async function submitForReview(pool: Pool, userId: string, horseId: string) {
  const horse = await ownedHorse(pool, horseId, userId)
  if (!["draft", "rejected"].includes(horse.status)) throw new ListingError("This listing has already been submitted")
  const { rows } = await pool.query<{ n: number; d: boolean }>(
    `select (select count(*) from horse_media where horse_id = $1)::int as n,
            (select description is not null and length(description) >= 40 from horses where id = $1) as d`,
    [horseId],
  )
  if (rows[0].n < MIN_PHOTOS) throw new ListingError(`Add at least ${MIN_PHOTOS} photos before submitting`)
  if (!rows[0].d) throw new ListingError("Add a description of at least a couple of sentences")
  await pool.query(`update horses set status = 'pending_review', moderation_note = null where id = $1`, [horseId])
  await audit(pool, { actorId: userId, action: "listing.submit", targetType: "horse", targetId: horseId })
}

export async function vendorHorses(pool: Pool, userId: string): Promise<VendorHorse[]> {
  const { rows } = await pool.query<{ id: string }>(
    `select h.id from horses h join seller_accounts s on s.id = h.seller_account_id
      where s.owner_user_id = $1 order by h.created_at desc`,
    [userId],
  )
  return Promise.all(rows.map((r) => getHorseForEdit(pool, r.id)))
}

/** Full horse record for the vendor edit screen and the moderation queue. Callers check access. */
export async function getHorseForEdit(pool: Pool, horseId: string): Promise<VendorHorse> {
  const { rows } = await pool.query(
    `select h.id, h.slug, h.name, h.sex, h.foaled_year as "foaledYear", h.colour, h.sire, h.dam, h.dam_sire as "damSire",
            h.microchip, h.best_mile as "bestMile", h.race_record as "raceRecord", h.description, h.location_text as "locationText",
            c.slug as "categorySlug", h.status, h.moderation_note as "moderationNote",
            (select json_build_object('name', se.name, 'slug', se.slug, 'lotNumber', l.lot_number, 'lotId', l.id, 'saleStatus', se.status, 'lotState', (select state->>'status' from engine_lots e where e.lot_id = l.id))
               from lots l join sale_events se on se.id = l.sale_event_id
              where l.horse_id = h.id and l.status <> 'withdrawn' order by se.created_at desc limit 1) as sale
       from horses h left join categories c on c.id = h.category_id where h.id = $1`,
    [horseId],
  )
  if (!rows[0]) throw new ListingError("Listing not found")
  const [photos, docs] = await Promise.all([
    pool.query(
      `select id, storage_key as key, is_primary as "isPrimary", width, height from horse_media where horse_id = $1 order by position`,
      [horseId],
    ),
    pool.query(`select id, title, kind from horse_documents where horse_id = $1 order by created_at`, [horseId]),
  ])
  return { ...rows[0], photos: photos.rows, documents: docs.rows } as VendorHorse
}

export async function isHorseOwner(pool: Pool, horseId: string, userId: string): Promise<boolean> {
  try {
    await ownedHorse(pool, horseId, userId)
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Moderation (LST-5)

export async function pendingListings(pool: Pool) {
  const { rows } = await pool.query<{ id: string; seller: string; submitted: string }>(
    `select h.id, s.display_name as seller, h.updated_at::text as submitted
       from horses h join seller_accounts s on s.id = h.seller_account_id
      where h.status = 'pending_review' order by h.updated_at`,
  )
  return Promise.all(rows.map(async (r) => ({ ...(await getHorseForEdit(pool, r.id)), seller: r.seller, submitted: r.submitted })))
}

export async function moderateListing(
  pool: Pool,
  m: { horseId: string; adminId: string; decision: "approve" | "reject"; note?: string | null },
) {
  if (m.decision === "reject" && !m.note?.trim()) throw new ListingError("Tell the vendor what to fix")
  const client = await pool.connect()
  try {
    await client.query("begin")
    const { rows } = await client.query<{ name: string; owner: string; slug: string }>(
      `update horses h set status = $2, moderation_note = $3, reviewed_by = $4, reviewed_at = now(),
              published_at = case when $2 = 'published' then now() else published_at end
         from seller_accounts s
        where h.id = $1 and s.id = h.seller_account_id and h.status = 'pending_review' and s.owner_user_id <> $4
        returning h.name, s.owner_user_id as owner, h.slug`,
      [m.horseId, m.decision === "approve" ? "published" : "rejected", m.note?.trim() || null, m.adminId],
    )
    const h = rows[0]
    if (!h) throw new ListingError("Listing not found, not waiting for review, or your own")
    // A first approved listing also verifies the seller profile.
    if (m.decision === "approve") {
      await client.query(`update seller_accounts set verification_status = 'verified' where owner_user_id = $1 and verification_status = 'pending'`, [h.owner])
    }
    await audit(client, { actorId: m.adminId, action: `listing.${m.decision}`, targetType: "horse", targetId: m.horseId, detail: { note: m.note ?? null } })
    await notify(client, {
      userId: h.owner,
      kind: m.decision === "approve" ? "listing_approved" : "listing_rejected",
      title: m.decision === "approve" ? `${h.name} is approved` : `${h.name} needs changes`,
      body:
        m.decision === "approve"
          ? `${h.name} passed review and can now be entered in a sale.`
          : `HarnessBid reviewed ${h.name} and asked for changes: ${m.note?.trim()}`,
      link: `/dashboard/listings/${m.horseId}`,
    })
    await client.query("commit")
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/**
 * Vet and x-ray documents (LST-4): visible to the vendor, admins, and bidders approved for a
 * sale the horse is in. Every view by anyone other than the vendor is logged.
 */
export async function openDocument(pool: Pool, documentId: string, userId: string, ip: string | null) {
  const { rows } = await pool.query<{ storage_key: string; content_type: string; title: string; allowed: boolean; is_owner: boolean }>(
    `select d.storage_key, d.content_type, d.title,
            (s.owner_user_id = $2) as is_owner,
            (s.owner_user_id = $2
              or exists (select 1 from "user" u where u.id = $2 and u.role = 'admin')
              or exists (select 1 from lots l join sale_registrations r on r.sale_event_id = l.sale_event_id
                          where l.horse_id = d.horse_id and l.status <> 'withdrawn' and r.user_id = $2 and r.status = 'approved')) as allowed
       from horse_documents d join horses h on h.id = d.horse_id join seller_accounts s on s.id = h.seller_account_id
      where d.id = $1`,
    [documentId, userId],
  )
  const d = rows[0]
  if (!d || !d.allowed) return null
  if (!d.is_owner) await pool.query(`insert into document_views (document_id, user_id, ip_address) values ($1, $2, $3)`, [documentId, userId, ip])
  return { key: d.storage_key, contentType: d.content_type, title: d.title }
}
