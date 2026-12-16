/**
 * Turns auction events into notifications (in-app, plus email when the user allows):
 *
 *   bid_accepted   -> the bidder who just lost the lead: "You've been outbid"
 *   lot_opened     -> watchers: "Lot N is open for bidding"
 *   lot_closed     -> winner, vendor, other bidders, watchers
 *   lot_withdrawn  -> watchers and anyone who bid
 *   closing soon   -> watchers, once, when a lot is within CLOSING_SOON_MS of closing
 *
 * Runs in the worker. Reads lot_events in order using a cursor in worker_cursors and queues
 * one pg-boss job per event in the same transaction (see lib/jobs). Every notification has
 * a dedupe key, so a retried job, a crash or a second worker can't send anything twice.
 */
import type { Pool, PoolClient } from "pg"
import { notify } from "./notifications"

const CURSOR = "lot-notifier"
export const CLOSING_SOON_MS = 15 * 60_000
/**
 * Events are read only once they're this old. global_id is assigned when a row is
 * inserted, not when its transaction commits, so a fresh event with a lower id could
 * still be invisible; bid transactions take milliseconds, so a short delay closes that gap.
 */
const SETTLE_MS = 2_000

const money = (cents: number | null) => (cents === null ? "-" : `A$${(cents / 100).toLocaleString("en-AU", { maximumFractionDigits: 0 })}`)

interface EventRow {
  global_id: string
  lot_id: string
  seq: string
  type: string
  payload: Record<string, unknown>
  lot_number: number
  horse_name: string
  sale_name: string
  vendor_id: string
}

type Db = Pool | PoolClient

async function watchers(db: Db, lotId: string): Promise<string[]> {
  const { rows } = await db.query<{ user_id: string }>(`select user_id from watchlist where lot_id = $1`, [lotId])
  return rows.map((r) => r.user_id)
}

async function bidders(db: Db, lotId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select distinct payload->>'bidderId' as id from lot_events where lot_id = $1 and type = 'bid_accepted'`,
    [lotId],
  )
  return rows.map((r) => r.id)
}

async function handle(db: Db, e: EventRow): Promise<number> {
  const lotLabel = `Lot ${e.lot_number}, ${e.horse_name}`
  const link = `/auctions/${e.lot_id}`
  const base = { lotId: e.lot_id, link }
  let sent = 0
  const send = async (userId: string, kind: string, title: string, body: string, email = true) => {
    if (await notify(db, { ...base, userId, kind, title, body, email, dedupeKey: `${kind}:${e.lot_id}:${e.seq}:${userId}` })) sent++
  }

  switch (e.type) {
    case "bid_accepted": {
      const leader = String(e.payload.leaderId)
      // Who led before this bid? The previous accepted bid's leader.
      const { rows } = await db.query<{ leader: string }>(
        `select payload->>'leaderId' as leader from lot_events
          where lot_id = $1 and type = 'bid_accepted' and seq < $2 order by seq desc limit 1`,
        [e.lot_id, e.seq],
      )
      const previous = rows[0]?.leader
      if (previous && previous !== leader) {
        // In a bidding war, email only if they haven't had an unread outbid alert for
        // this lot in the last 10 minutes; the in-app alert is always added.
        const { rowCount: recent } = await db.query(
          `select 1 from notifications where user_id = $1 and lot_id = $2 and kind = 'outbid'
              and read_at is null and created_at > now() - interval '10 minutes' limit 1`,
          [previous, e.lot_id],
        )
        await send(previous, "outbid", `You've been outbid on ${lotLabel}`, `The bid is now ${money(Number(e.payload.priceCents))} in ${e.sale_name}. Bid again before the lot closes.`, !recent)
      }
      break
    }
    case "lot_opened":
      for (const u of await watchers(db, e.lot_id)) {
        await send(u, "lot_opened", `${lotLabel} is open for bidding`, `Bidding has opened in ${e.sale_name}.`)
      }
      break
    case "lot_withdrawn": {
      const people = new Set([...(await watchers(db, e.lot_id)), ...(await bidders(db, e.lot_id))])
      for (const u of people) await send(u, "lot_withdrawn", `${lotLabel} has been withdrawn`, `This lot was withdrawn from ${e.sale_name}.`)
      break
    }
    case "bid_voided": {
      // Tell the bidder whose bid HarnessBid retracted, and whoever leads now if that changed.
      const voidedBidder = String(e.payload.bidderId)
      await send(voidedBidder, "bid_voided", `Your bid on ${lotLabel} was retracted`, `HarnessBid retracted one of your bids in ${e.sale_name}. Reason: ${String(e.payload.reason)}. You can bid again while the lot is open.`)
      const leader = (e.payload.leaderId as string | null) ?? null
      if (leader && leader !== voidedBidder) {
        await send(leader, "lead_after_void", `You now lead ${lotLabel}`, `A bid was retracted, so you lead at ${money(Number(e.payload.priceCents))} in ${e.sale_name}.`)
      }
      break
    }
    case "lot_voided": {
      const people = new Set([e.vendor_id, ...(await watchers(db, e.lot_id)), ...(await bidders(db, e.lot_id))])
      for (const u of people) {
        await send(u, "lot_voided", `${lotLabel} has been voided`, `HarnessBid voided this lot in ${e.sale_name}, so there is no sale. Reason: ${String(e.payload.reason)}.`)
      }
      break
    }
    case "lot_closed": {
      const outcome = e.payload.outcome as "sold" | "passed_in"
      const price = (e.payload.priceCents as number | null) ?? null
      const leader = (e.payload.leaderId as string | null) ?? null
      const done = new Set<string>()
      if (leader) {
        done.add(leader)
        if (outcome === "sold") {
          await send(leader, "lot_won", `You won ${lotLabel}`, `Your bid of ${money(price)} won the lot in ${e.sale_name}. Payment and collection details follow the conditions of sale; we'll be in touch within one business day.`)
        } else {
          await send(leader, "lot_passed_in", `${lotLabel} passed in`, `Your bid of ${money(price)} was the highest but didn't reach the reserve. The vendor may contact you to negotiate.`)
        }
      }
      done.add(e.vendor_id)
      await send(
        e.vendor_id,
        outcome === "sold" ? "vendor_sold" : "vendor_passed_in",
        outcome === "sold" ? `${lotLabel} sold for ${money(price)}` : `${lotLabel} passed in`,
        outcome === "sold"
          ? `Your horse sold in ${e.sale_name}. We'll confirm the buyer's details once payment is arranged.`
          : price
            ? `The highest bid was ${money(price)}, below your reserve. You can negotiate with the top bidder through HarnessBid.`
            : `There were no bids. Contact us about re-offering the horse.`,
      )
      for (const u of await bidders(db, e.lot_id)) {
        if (done.has(u)) continue
        done.add(u)
        await send(u, "lot_lost", `${lotLabel} has closed`, outcome === "sold" ? `It sold to another bidder for ${money(price)}.` : `It passed in at ${money(price)}.`)
      }
      for (const u of await watchers(db, e.lot_id)) {
        if (done.has(u)) continue
        // In-app only: watchers who didn't bid don't need an email for every close.
        await send(u, "lot_closed", `${lotLabel} has closed`, outcome === "sold" ? `Sold for ${money(price)}.` : price ? `Passed in at ${money(price)}.` : "Passed in with no bids.", false)
      }
      break
    }
  }
  return sent
}

const EVENT_COLUMNS = `ev.global_id, ev.lot_id, ev.seq, ev.type, ev.payload,
              l.lot_number, h.name as horse_name, se.name as sale_name, s.owner_user_id as vendor_id
         from lot_events ev
         join lots l on l.id = ev.lot_id
         join horses h on h.id = l.horse_id
         join seller_accounts s on s.id = h.seller_account_id
         join sale_events se on se.id = l.sale_event_id`
const NOTIFY_TYPES = `('bid_accepted', 'lot_opened', 'lot_closed', 'lot_withdrawn', 'bid_voided', 'lot_voided')`

/**
 * Takes the next settled events after the cursor, hands them to `consume` and advances the
 * cursor, all in one transaction. A second worker waits on the cursor lock instead of
 * repeating the work.
 */
async function takeEvents(
  pool: Pool,
  opts: { batch?: number; settleMs?: number },
  consume: (client: PoolClient, rows: EventRow[]) => Promise<void>,
): Promise<number> {
  const batch = opts.batch ?? 200
  const settleMs = opts.settleMs ?? SETTLE_MS
  const client = await pool.connect()
  try {
    await client.query("begin")
    await client.query(`insert into worker_cursors (name, position) values ($1, 0) on conflict do nothing`, [CURSOR])
    const { rows: cur } = await client.query<{ position: string }>(`select position from worker_cursors where name = $1 for update`, [CURSOR])
    const { rows } = await client.query<EventRow>(
      `select ${EVENT_COLUMNS}
        where ev.global_id > $1
          and ev.type in ${NOTIFY_TYPES}
          and ev.recorded_at < now() - make_interval(secs => $3)
        order by ev.global_id
        limit $2`,
      [cur[0].position, batch, settleMs / 1000],
    )
    if (rows.length) {
      await consume(client, rows)
      await client.query(`update worker_cursors set position = $2, updated_at = now() where name = $1`, [CURSOR, rows[rows.length - 1].global_id])
    }
    await client.query("commit")
    return rows.length
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/**
 * Processes up to `batch` new lot events inline (no job queue). Used by tests and as a
 * fallback; one failing event holds back the rest, so the worker uses the queue instead.
 */
export async function processLotEvents(pool: Pool, opts: { batch?: number; settleMs?: number } = {}): Promise<number> {
  return takeEvents(pool, opts, async (client, rows) => {
    for (const row of rows) await handle(client, row)
  })
}

/**
 * Queues one job per new lot event. The jobs are written in the same transaction as the
 * cursor, so every event is queued exactly once even if the worker crashes mid-way.
 */
export async function enqueueLotEvents(
  pool: Pool,
  enqueue: (client: PoolClient, globalIds: string[]) => Promise<void>,
  opts: { batch?: number; settleMs?: number } = {},
): Promise<number> {
  return takeEvents(pool, opts, (client, rows) => enqueue(client, rows.map((r) => r.global_id)))
}

/**
 * Sends the notifications for one lot event (a queue job). Safe to retry: every
 * notification has a dedupe key, so a retry never sends anything twice.
 */
export async function notifyLotEvent(pool: Pool, globalId: string): Promise<number> {
  const client = await pool.connect()
  try {
    await client.query("begin")
    const { rows } = await client.query<EventRow>(`select ${EVENT_COLUMNS} where ev.global_id = $1 and ev.type in ${NOTIFY_TYPES}`, [globalId])
    const sent = rows.length ? await handle(client, rows[0]) : 0
    await client.query("commit")
    return sent
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/** Tells watchers once when an open lot is about to close. Returns how many were sent. */
export async function sendClosingSoonAlerts(pool: Pool, now = Date.now()): Promise<number> {
  const client = await pool.connect()
  let sent = 0
  try {
    await client.query("begin")
    const { rows } = await client.query<{ user_id: string; lot_id: string; lot_number: number; horse_name: string; closes_at: string; price: string | null }>(
      `select w.user_id, w.lot_id, l.lot_number, h.name as horse_name,
              e.state->>'closesAt' as closes_at, e.state->>'priceCents' as price
         from watchlist w
         join engine_lots e on e.lot_id = w.lot_id
         join lots l on l.id = w.lot_id
         join horses h on h.id = l.horse_id
        where w.closing_alert_sent_at is null
          and e.state->>'status' = 'open'
          and (e.state->>'closesAt')::bigint <= $1
        for update of w skip locked`,
      [now + CLOSING_SOON_MS],
    )
    for (const r of rows) {
      const mins = Math.max(1, Math.round((Number(r.closes_at) - now) / 60_000))
      const created = await notify(client, {
        userId: r.user_id,
        kind: "closing_soon",
        title: `Lot ${r.lot_number}, ${r.horse_name} closes in ${mins} min`,
        body: r.price ? `The bid is ${money(Number(r.price))}.` : "No bids yet.",
        link: `/auctions/${r.lot_id}`,
        lotId: r.lot_id,
        dedupeKey: `closing_soon:${r.lot_id}:${r.user_id}`,
      })
      if (created) sent++
      await client.query(`update watchlist set closing_alert_sent_at = now() where user_id = $1 and lot_id = $2`, [r.user_id, r.lot_id])
    }
    await client.query("commit")
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
  return sent
}
