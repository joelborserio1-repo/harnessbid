import { createHash } from "node:crypto"
import { canonicalJson } from "./canonical"
import type { LotEvent } from "./types"

export { canonicalJson }

export const GENESIS_HASH = "0".repeat(64)

/** hash_n = sha256(lotId | hash_{n-1} | canonical(event_n)) */
export function chainHash(lotId: string, prevHash: string, event: LotEvent): string {
  return createHash("sha256").update(`${lotId}|${prevHash}|${canonicalJson(event)}`).digest("hex")
}

export interface HashedEvent {
  event: LotEvent
  prevHash: string
  hash: string
}

/** Returns the seq of the first broken link, or null if the chain is intact. */
export function verifyChain(lotId: string, rows: readonly HashedEvent[]): number | null {
  let prev = GENESIS_HASH
  for (const row of rows) {
    if (row.prevHash !== prev || chainHash(lotId, prev, row.event) !== row.hash) return row.event.seq
    prev = row.hash
  }
  return null
}
