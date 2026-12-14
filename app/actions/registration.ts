"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { requireAdmin, requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { approveRegistration, rejectRegistration, RegistrationError, requestRegistration } from "@/lib/registrations"

export type ActionState = { error?: string; ok?: string } | undefined

const dollarsToCents = (v: FormDataEntryValue | null) => Math.round(Number(String(v ?? "").replace(/[^0-9.]/g, "")) * 100)

export async function registerForSale(_prev: ActionState, form: FormData): Promise<ActionState> {
  const saleSlug = String(form.get("saleSlug") ?? "")
  const user = await requireUser(`/sale-events/${saleSlug}/register`)
  if (!user.twoFactorEnabled) redirect(`/account/security?next=${encodeURIComponent(`/sale-events/${saleSlug}/register`)}`)
  try {
    await requestRegistration(getPool(), {
      saleId: String(form.get("saleId") ?? ""),
      userId: user.id,
      requestedLimitCents: dollarsToCents(form.get("limit")),
      connectedVendorIds: form.getAll("connected").map(String),
      connectionNotes: String(form.get("notes") ?? ""),
      acceptConditions: form.get("accept") === "on",
    })
  } catch (error) {
    if (error instanceof RegistrationError) return { error: error.message }
    throw error
  }
  revalidatePath("/account")
  redirect("/account?registered=1")
}

export async function approveRegistrationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin()
  try {
    const { paddleNumber } = await approveRegistration(getPool(), {
      registrationId: String(form.get("id")),
      adminId: admin.id,
      limitCents: dollarsToCents(form.get("limit")),
      note: String(form.get("note") ?? ""),
    })
    revalidatePath("/admin/registrations")
    return { ok: `Approved as bidder ${paddleNumber}` }
  } catch (error) {
    if (error instanceof RegistrationError) return { error: error.message }
    throw error
  }
}

export async function rejectRegistrationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin()
  try {
    await rejectRegistration(getPool(), { registrationId: String(form.get("id")), adminId: admin.id, note: String(form.get("note") ?? "") })
    revalidatePath("/admin/registrations")
    return { ok: "Rejected" }
  } catch (error) {
    if (error instanceof RegistrationError) return { error: error.message }
    throw error
  }
}
