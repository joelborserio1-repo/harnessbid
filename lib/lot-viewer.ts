/**
 * What the live lot screen needs to know about the person looking at it, and the
 * public bid history. Server-only.
 */
import type { Pool } from "pg"

export interface LotViewer {
  signedIn: boolean
  mfaEnabled: boolean
  /** Their registration for this lot's sale, if any. */
  registration: { status: "pending" | "approved" | "rejected" | "suspended"; limitCents: number; paddleNumber: number | null } | null
  /** The vendor of this lot (sellers can't bid on their own horses). */
  isVendor: boolean
  watching: boolean
  /** Their current maximum on this lot (private to them), and whether they lead. */
  yourMaxCents: number | null
  youLead: boolean
}

export interface BidHistoryEntry {
  seq: number
  at: number
  priceCents: number
  /** Paddle number of the bidder leading after this bid; null if unknown. */
  paddle: number | null
  you: boolean
}

export const SIGNED_OUT: LotViewer = {
  signedIn: false,
  mfaEnabled: false,
  registration: null,
  isVendor: false,
  watching: false,
  yourMaxCents: null,
  youLead: false,
}

export async function lotViewer(pool: Pool, lotId: string, user: { id: string; twoFactorEnabled: boolean } | null): Promise<LotViewer> {
  if (!user) return SIGNED_OUT
  const { rows } = await pool.query<{
    status: NonNullable<LotViewer["registration"]>["status"] | null
    limit_cents: string | null
    paddle_number: number | null
    is_vendor: boolean
    watching: boolean
    your_max: string | null
    leader_id: string | null
  }>(
    `select r.status, r.limit_cents, r.paddle_number,
            (s.owner_user_id = $2) as is_vendor,
            exists (select 1 from watchlist w where w.lot_id = l.id and w.user_id = $2) as watching,
            (select (payload->>'maxCents') from lot_events ev
              where ev.lot_id = l.id and ev.type = 'bid_accepted' and ev.payload->>'bidderId' = $2::text
                and not exists (select 1 from lot_events v where v.lot_id = ev.lot_id and v.type = 'bid_voided'
                                 and (v.payload->>'voidedSeq')::bigint = ev.seq)
              order by ev.seq desc limit 1) as your_max,
            e.state->>'leaderId' as leader_id
       from lots l
       join horses h on h.id = l.horse_id
       join seller_accounts s on s.id = h.seller_account_id
       left join engine_lots e on e.lot_id = l.id
       left join sale_registrations r on r.sale_event_id = l.sale_event_id and r.user_id = $2
      where l.id = $1`,
    [lotId, user.id],
  )
  const r = rows[0]
  if (!r) return { ...SIGNED_OUT, signedIn: true, mfaEnabled: user.twoFactorEnabled }
  return {
    signedIn: true,
    mfaEnabled: user.twoFactorEnabled,
    registration: r.status ? { status: r.status, limitCents: Number(r.limit_cents ?? 0), paddleNumber: r.paddle_number } : null,
    isVendor: r.is_vendor,
    watching: r.watching,
    yourMaxCents: r.your_max === null ? null : Number(r.your_max),
    youLead: r.leader_id !== null && r.leader_id === user.id,
  }
}

/**
 * Public bid history: one entry each time the price changed, newest first, labelled by
 * the leading bidder's paddle number. Never shows maximums or names.
 */
export async function bidHistory(pool: Pool, lotId: string, viewerId: string | null, limit = 30): Promise<BidHistoryEntry[]> {
  const { rows } = await pool.query<{ seq: string; at: Date; price: string; leader: string; paddle: number | null }>(
    `select ev.seq, ev.occurred_at as at, ev.payload->>'priceCents' as price, ev.payload->>'leaderId' as leader, r.paddle_number as paddle
       from lot_events ev
       join lots l on l.id = ev.lot_id
       left join sale_registrations r on r.sale_event_id = l.sale_event_id and r.user_id::text = ev.payload->>'leaderId'
      where ev.lot_id = $1 and ev.type in ('bid_accepted', 'bid_voided')
        and ev.payload->>'priceCents' is not null
        -- Retracted bids drop out; the retraction itself shows the corrected price.
        and not exists (select 1 from lot_events v where v.lot_id = ev.lot_id and v.type = 'bid_voided'
                         and (v.payload->>'voidedSeq')::bigint = ev.seq)
      order by ev.seq desc
      limit $2`,
    [lotId, limit * 2],
  )
  // Several accepted bids can leave the price unchanged (a lower maximum under the
  // leader's proxy still moves it; an equal one may not). Keep price changes only.
  const out: BidHistoryEntry[] = []
  for (let i = 0; i < rows.length && out.length < limit; i++) {
    const row = rows[i]
    const older = rows[i + 1]
    if (older && older.price === row.price && older.leader === row.leader) continue
    out.push({
      seq: Number(row.seq),
      at: new Date(row.at).getTime(),
      priceCents: Number(row.price),
      paddle: row.paddle,
      you: viewerId !== null && row.leader === viewerId,
    })
  }
  return out
}
