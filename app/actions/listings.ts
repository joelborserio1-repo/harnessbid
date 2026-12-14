"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { requireAdmin, requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { createHorse, ListingError, moderateListing, removePhoto, setPrimaryPhoto, submitForReview, updateHorse, type HorseInput } from "@/lib/listings"
import { createSellerAccount, SellerError } from "@/lib/sellers"
import { SaleError, withdrawLot } from "@/lib/sales"
import type { ActionState } from "./registration"

function horseInput(form: FormData): HorseInput {
  const str = (k: string) => String(form.get(k) ?? "")
  const year = str("foaledYear").trim()
  return {
    name: str("name"),
    microchip: str("microchip"),
    sex: str("sex"),
    foaledYear: year ? Number(year) : null,
    colour: str("colour"),
    sire: str("sire"),
    dam: str("dam"),
    damSire: str("damSire"),
    bestMile: str("bestMile"),
    raceRecord: str("raceRecord"),
    description: str("description"),
    locationText: str("locationText"),
    categorySlug: str("category") || null,
  }
}

function known(error: unknown): string | null {
  return error instanceof ListingError || error instanceof SellerError || error instanceof SaleError ? error.message : null
}

export async function createSellerAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser("/sell/horse")
  try {
    await createSellerAccount(getPool(), user.id, {
      displayName: String(form.get("displayName") ?? ""),
      accountType: String(form.get("accountType") ?? ""),
      locationText: String(form.get("locationText") ?? ""),
      bio: String(form.get("bio") ?? ""),
    })
  } catch (error) {
    const m = known(error)
    if (m) return { error: m }
    throw error
  }
  revalidatePath("/sell/horse")
  redirect("/sell/horse")
}

export async function createHorseAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser("/sell/horse")
  let id: string
  try {
    id = await createHorse(getPool(), user.id, horseInput(form))
  } catch (error) {
    const m = known(error)
    if (m) return { error: m }
    throw error
  }
  redirect(`/dashboard/listings/${id}?created=1`)
}

export async function updateHorseAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser("/dashboard/listings")
  const id = String(form.get("horseId"))
  try {
    await updateHorse(getPool(), user.id, id, horseInput(form))
  } catch (error) {
    const m = known(error)
    if (m) return { error: m }
    throw error
  }
  revalidatePath(`/dashboard/listings/${id}`)
  return { ok: "Saved" }
}

export async function submitHorseAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser("/dashboard/listings")
  const id = String(form.get("horseId"))
  try {
    await submitForReview(getPool(), user.id, id)
  } catch (error) {
    const m = known(error)
    if (m) return { error: m }
    throw error
  }
  revalidatePath(`/dashboard/listings/${id}`)
  return { ok: "Submitted for review. We'll email you when it's approved." }
}

export async function photoAction(form: FormData) {
  const user = await requireUser("/dashboard/listings")
  const horseId = String(form.get("horseId"))
  const photoId = String(form.get("photoId"))
  if (form.get("op") === "remove") await removePhoto(getPool(), user.id, horseId, photoId)
  else await setPrimaryPhoto(getPool(), user.id, horseId, photoId)
  revalidatePath(`/dashboard/listings/${horseId}`)
}

export async function moderateAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin()
  const decision = form.get("decision") === "approve" ? "approve" : "reject"
  try {
    await moderateListing(getPool(), { horseId: String(form.get("horseId")), adminId: admin.id, decision, note: String(form.get("note") ?? "") })
  } catch (error) {
    const m = known(error)
    if (m) return { error: m }
    throw error
  }
  revalidatePath("/admin/listings")
  return { ok: decision === "approve" ? "Approved and published" : "Sent back to the vendor" }
}

export async function withdrawLotAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser("/dashboard/listings")
  try {
    await withdrawLot(getPool(), { id: user.id, role: user.role }, String(form.get("lotId")), String(form.get("reason") ?? ""))
  } catch (error) {
    const m = known(error)
    if (m) return { error: m }
    throw error
  }
  revalidatePath("/dashboard/listings")
  revalidatePath("/admin/sales")
  return { ok: "Withdrawn" }
}
