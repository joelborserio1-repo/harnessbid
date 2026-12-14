"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { requireAdmin, requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import {
  buyerReportsPaid,
  cancelPendingPaymentDetails,
  liftSuspension,
  savePaymentDetails,
  setFeeStatus,
  SettlementError,
  vendorConfirmsPaid,
  vendorReportsDefault,
} from "@/lib/settlements"
import type { ActionState } from "./registration"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function run(work: () => Promise<unknown>, ok: string, paths: string[]): Promise<ActionState> {
  try {
    await work()
  } catch (error) {
    if (error instanceof SettlementError) return { error: error.message }
    throw error
  }
  for (const p of paths) revalidatePath(p)
  return { ok }
}

function lotIdFrom(form: FormData): string {
  const lotId = String(form.get("lotId") ?? "")
  if (!UUID.test(lotId)) throw new SettlementError("That sale wasn't found.")
  return lotId
}

export async function buyerPaidAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser("/account/purchases")
  return run(() => buyerReportsPaid(getPool(), user.id, lotIdFrom(form)), "Marked as paid. The vendor has been asked to confirm it.", ["/account/purchases"])
}

export async function vendorConfirmAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser("/account/sales")
  return run(() => vendorConfirmsPaid(getPool(), user.id, lotIdFrom(form)), "Payment confirmed. The buyer has been told to start the HarnessWeb transfer.", ["/account/sales"])
}

export async function vendorDefaultAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser("/account/sales")
  return run(
    () => vendorReportsDefault(getPool(), user.id, lotIdFrom(form), String(form.get("note") ?? "")),
    "Non-payment reported. The buyer's bidding is suspended and HarnessBid staff will review it.",
    ["/account/sales"],
  )
}

export async function savePaymentDetailsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser("/account/payment-details")
  // Bank details decide where buyers send money, so they need two-factor sign-in.
  if (!user.twoFactorEnabled) redirect(`/account/security?next=${encodeURIComponent("/account/payment-details")}`)
  let message = ""
  const result = await run(
    async () => {
      const r = await savePaymentDetails(getPool(), user.id, {
        accountName: String(form.get("accountName") ?? ""),
        bsb: String(form.get("bsb") ?? ""),
        accountNumber: String(form.get("accountNumber") ?? ""),
        payid: String(form.get("payid") ?? ""),
      })
      message = r.immediate
        ? "Saved. Buyers will see these details when they win one of your lots."
        : "Change saved. For your security it takes effect in 48 hours; we've emailed you about it."
    },
    "",
    ["/account/payment-details"],
  )
  return result?.error ? result : { ok: message }
}

export async function cancelPaymentDetailsChangeAction(): Promise<void> {
  const user = await requireUser("/account/payment-details")
  await cancelPendingPaymentDetails(getPool(), user.id)
  revalidatePath("/account/payment-details")
}

export async function adminFeeStatusAction(form: FormData): Promise<void> {
  const admin = await requireAdmin()
  const status = String(form.get("status"))
  if (status !== "charged" && status !== "waived" && status !== "due") return
  await setFeeStatus(getPool(), admin.id, lotIdFrom(form), status)
  revalidatePath("/admin/settlements")
}

export async function adminLiftSuspensionAction(form: FormData): Promise<void> {
  const admin = await requireAdmin()
  const userId = String(form.get("userId") ?? "")
  if (!UUID.test(userId)) return
  await liftSuspension(getPool(), admin.id, userId)
  revalidatePath("/admin/settlements")
}
