"use server"

import { revalidatePath } from "next/cache"
import { requireAdmin } from "@/lib/auth/server"
import {
  adminExtend,
  adminPause,
  adminResume,
  announce,
  cancelApproval,
  ControlRoomError,
  decideApproval,
  pauseSale,
  requestBidVoid,
  requestLotVoid,
  resumeSale,
} from "@/lib/control-room"
import { getPool } from "@/lib/db/pool"
import type { ActionState } from "./registration"

const str = (form: FormData, key: string) => String(form.get(key) ?? "")

async function run(form: FormData, fn: (admin: { id: string; name: string }) => Promise<string>): Promise<ActionState> {
  const admin = await requireAdmin()
  let message: string
  try {
    message = await fn({ id: admin.id, name: admin.name })
  } catch (error) {
    if (error instanceof ControlRoomError) return { error: error.message }
    throw error
  }
  const saleId = str(form, "saleId")
  if (saleId) revalidatePath(`/admin/sales/${saleId}/live`)
  revalidatePath("/admin/approvals")
  return { ok: message }
}

export async function lotControlAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(form, async (admin) => {
    const lotId = str(form, "lotId")
    const reason = str(form, "reason")
    switch (str(form, "op")) {
      case "pause":
        await adminPause(getPool(), admin, lotId, reason)
        return "Paused"
      case "resume":
        await adminResume(getPool(), admin, lotId, reason)
        return "Resumed; the close moved by the time it was paused"
      case "extend": {
        const minutes = Number(str(form, "minutes"))
        await adminExtend(getPool(), admin, lotId, minutes, reason)
        return `Close extended by ${minutes} min`
      }
      default:
        throw new ControlRoomError("Unknown command")
    }
  })
}

export async function saleControlAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(form, async (admin) => {
    const saleId = str(form, "saleId")
    const reason = str(form, "reason")
    if (str(form, "op") === "pause_all") {
      const n = await pauseSale(getPool(), admin, saleId, reason)
      return n ? `Paused ${n} open lot${n === 1 ? "" : "s"}` : "No lots were open"
    }
    const n = await resumeSale(getPool(), admin, saleId, reason)
    return n ? `Resumed ${n} lot${n === 1 ? "" : "s"}` : "No staff-paused lots to resume"
  })
}

export async function announceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(form, async (admin) => {
    const { lots, bidders } = await announce(getPool(), admin, str(form, "saleId"), str(form, "body"))
    return `Sent: shown on ${lots} live lot screen${lots === 1 ? "" : "s"}, notified ${bidders} approved bidder${bidders === 1 ? "" : "s"}`
  })
}

export async function requestVoidAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(form, async (admin) => {
    const lotId = str(form, "lotId")
    const reason = str(form, "reason")
    if (str(form, "kind") === "void_bid") {
      await requestBidVoid(getPool(), admin, lotId, Number(str(form, "bidSeq")), reason)
      return "Retraction requested: a second admin must approve it"
    }
    await requestLotVoid(getPool(), admin, lotId, reason)
    return "Void requested: a second admin must approve it"
  })
}

export async function decideApprovalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(form, async (admin) => {
    const op = str(form, "op")
    const id = str(form, "approvalId")
    if (op === "cancel") {
      await cancelApproval(getPool(), admin, id)
      return "Request cancelled"
    }
    const r = await decideApproval(getPool(), admin, id, op === "approve" ? "approve" : "reject", str(form, "note"))
    if (r.status === "failed") throw new ControlRoomError(r.message)
    return r.message
  })
}
