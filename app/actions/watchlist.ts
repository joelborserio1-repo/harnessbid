"use server"

import { refresh, revalidatePath } from "next/cache"
import { currentUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { setWatching, WatchlistError } from "@/lib/watchlist"

export type WatchResult = { ok: true; watching: boolean } | { ok: false; error: string; signIn?: boolean }

export async function setWatchingAction(lotId: string, watch: boolean): Promise<WatchResult> {
  const user = await currentUser()
  if (!user) return { ok: false, error: "Sign in to watch lots", signIn: true }
  if (!/^[0-9a-f-]{36}$/i.test(lotId)) return { ok: false, error: "Unknown lot" }
  try {
    const watching = await setWatching(getPool(), user.id, lotId, watch)
    revalidatePath("/watchlist")
    revalidatePath(`/auctions/${lotId}`)
    // Re-renders the current page (watcher counts, or removes the card on /watchlist).
    refresh()
    return { ok: true, watching }
  } catch (error) {
    if (error instanceof WatchlistError) return { ok: false, error: error.message }
    throw error
  }
}
