"use server"

import { revalidatePath } from "next/cache"
import { requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { buyNow, makeOffer, OfferError, respondToOffer, saveListing, withdrawListing, type Response } from "@/lib/private-treaty"
import type { ActionState } from "./registration"

const str = (form: FormData, key: string) => String(form.get(key) ?? "")
const cents = (v: string) => {
  const s = v.replace(/[^0-9.]/g, "")
  return s ? Math.round(Number(s) * 100) : null
}

async function run(next: string, form: FormData, fn: (user: { id: string; name: string; twoFactorEnabled: boolean }) => Promise<string>): Promise<ActionState> {
  const user = await requireUser(next)
  let message: string
  try {
    message = await fn({ id: user.id, name: user.name, twoFactorEnabled: user.twoFactorEnabled })
  } catch (error) {
    if (error instanceof OfferError) return { error: error.message }
    throw error
  }
  const listingId = str(form, "listingId")
  const horseId = str(form, "horseId")
  revalidatePath("/horses/buy-now")
  if (listingId) revalidatePath(`/horses/buy-now/${listingId}`)
  if (horseId) revalidatePath(`/dashboard/listings/${horseId}`)
  revalidatePath("/account/offers")
  return { ok: message }
}

export async function saveListingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const horseId = str(form, "horseId")
  return run(`/dashboard/listings/${horseId}`, form, async (user) => {
    const acceptsOffers = form.get("acceptsOffers") === "on"
    await saveListing(getPool(), user, horseId, {
      buyNowCents: cents(str(form, "buyNow")),
      acceptsOffers,
      minOfferCents: cents(str(form, "minOffer")),
    })
    return "Saved: it's listed on Buy now"
  })
}

export async function withdrawListingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(`/dashboard/listings/${str(form, "horseId")}`, form, async (user) => {
    await withdrawListing(getPool(), user, str(form, "listingId"))
    return "Withdrawn from Buy now; open offers were closed"
  })
}

export async function makeOfferAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const listingId = str(form, "listingId")
  return run(`/horses/buy-now/${listingId}`, form, async (user) => {
    await makeOffer(getPool(), user, listingId, {
      amountCents: cents(str(form, "amount")) ?? NaN,
      message: str(form, "message"),
      ttlHours: Number(str(form, "ttl")),
    })
    return "Offer sent: the vendor has been told"
  })
}

export async function buyNowAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const listingId = str(form, "listingId")
  return run(`/horses/buy-now/${listingId}`, form, async (user) => {
    await buyNow(getPool(), user, listingId, Number(str(form, "priceCents")))
    return "It's yours: the vendor will contact you to arrange payment and transfer"
  })
}

export async function respondAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const next = str(form, "horseId") ? `/dashboard/listings/${str(form, "horseId")}` : `/horses/buy-now/${str(form, "listingId")}`
  return run(next, form, async (user) => {
    const action = str(form, "op")
    let r: Response
    if (action === "accept") r = { action: "accept" }
    else if (action === "decline") r = { action: "decline", note: str(form, "note") }
    else if (action === "withdraw") r = { action: "withdraw" }
    else if (action === "counter") r = { action: "counter", amountCents: cents(str(form, "amount")) ?? NaN, message: str(form, "note"), ttlHours: Number(str(form, "ttl")) }
    else throw new OfferError("Unknown action")
    const result = await respondToOffer(getPool(), user, str(form, "offerId"), r)
    if (result.expired) throw new OfferError("That offer had already expired")
    if (result.sold) return "Accepted: the sale is agreed"
    return ({ decline: "Declined", withdraw: "Withdrawn", counter: "Counter-offer sent" } as Record<string, string>)[action] ?? "Done"
  })
}
