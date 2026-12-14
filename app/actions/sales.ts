"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { requireAdmin } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { addLot, createSale, moveLot, publishSale, removeLot, SaleError, updateLotPrices, updateSale, type SaleInput } from "@/lib/sales"
import { zonedInputToDate } from "@/lib/time"
import type { ActionState } from "./registration"

const cents = (v: FormDataEntryValue | null) => {
  const s = String(v ?? "").replace(/[^0-9.]/g, "")
  return s ? Math.round(Number(s) * 100) : null
}

function saleInput(form: FormData): SaleInput {
  return {
    name: String(form.get("name") ?? ""),
    description: String(form.get("description") ?? ""),
    opensAt: zonedInputToDate(String(form.get("opensAt") ?? "")),
    firstCloseAt: zonedInputToDate(String(form.get("firstCloseAt") ?? "")),
    closeGapSeconds: Math.round(Number(form.get("closeGapMinutes") ?? 2) * 60),
    softCloseSeconds: Math.round(Number(form.get("softCloseMinutes") ?? 2) * 60),
    conditions: String(form.get("conditions") ?? ""),
  }
}

async function guard(fn: () => Promise<unknown>, okMessage: string, saleId?: string): Promise<ActionState> {
  try {
    await fn()
  } catch (error) {
    if (error instanceof SaleError) return { error: error.message }
    throw error
  }
  revalidatePath("/admin/sales")
  if (saleId) revalidatePath(`/admin/sales/${saleId}`)
  return { ok: okMessage }
}

export async function createSaleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin()
  let id: string
  try {
    id = await createSale(getPool(), admin.id, saleInput(form))
  } catch (error) {
    if (error instanceof SaleError) return { error: error.message }
    throw error
  }
  redirect(`/admin/sales/${id}`)
}

export async function updateSaleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin()
  const id = String(form.get("saleId"))
  return guard(() => updateSale(getPool(), admin.id, id, saleInput(form)), "Sale details saved", id)
}

export async function addLotAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin()
  const id = String(form.get("saleId"))
  return guard(
    () => addLot(getPool(), admin.id, id, { horseId: String(form.get("horseId")), startCents: cents(form.get("start")) ?? 0, reserveCents: cents(form.get("reserve")) }),
    "Lot added",
    id,
  )
}

export async function lotPricesAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin()
  return guard(
    () => updateLotPrices(getPool(), admin.id, String(form.get("lotId")), cents(form.get("start")) ?? 0, cents(form.get("reserve"))),
    "Saved",
    String(form.get("saleId")),
  )
}

export async function lotOrderAction(form: FormData) {
  const admin = await requireAdmin()
  const lotId = String(form.get("lotId"))
  const op = String(form.get("op"))
  if (op === "remove") await removeLot(getPool(), admin.id, lotId)
  else await moveLot(getPool(), admin.id, lotId, op === "up" ? -1 : 1)
  revalidatePath(`/admin/sales/${String(form.get("saleId"))}`)
}

export async function publishSaleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin()
  const id = String(form.get("saleId"))
  return guard(() => publishSale(getPool(), admin.id, id), "Published. The catalogue is live and lots will open on time.", id)
}
