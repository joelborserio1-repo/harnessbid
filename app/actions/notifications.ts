"use server"

import { revalidatePath } from "next/cache"
import { requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { markRead, setPreferences } from "@/lib/notify/inbox"
import type { ActionState } from "./registration"

export async function markReadAction(upTo: string): Promise<void> {
  const user = await requireUser("/account/notifications")
  if (/^\d+$/.test(upTo)) await markRead(getPool(), user.id, upTo)
  revalidatePath("/account/notifications")
}

export async function savePreferencesAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser("/account/notifications")
  await setPreferences(getPool(), user.id, { email: form.get("email") === "on" })
  revalidatePath("/account/notifications")
  return { ok: "Saved" }
}
