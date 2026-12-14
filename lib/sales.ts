/**
 * Sale builder (SAL-1), lot management, publishing to the auction engine, and
 * withdrawal before opening (SAL-4). Lots close one after another, `close_gap_seconds`
 * apart, starting at `first_close_at`; soft close can push each one later.
 */
import type { Pool, PoolClient } from "pg"
import { DEFAULT_INCREMENTS, validateIncrementTable } from "@/lib/auction/increments"
import { createEngineLot, runLotCommand } from "@/lib/auction/store"
import type { IncrementTable, LotState } from "@/lib/auction/types"
import { audit, notify } from "@/lib/notify/notifications"
import { uniqueSlug } from "@/lib/sellers"

export class SaleError extends Error {}

export interface SaleInput {
  name: string
  description?: string | null
  opensAt: Date
  firstCloseAt: Date
  closeGapSeconds: number
  softCloseSeconds: number
  conditions?: string | null
}

function validateSale(i: SaleInput) {
  if (i.name.trim().length < 3) throw new SaleError("Give the sale a name")
  if (Number.isNaN(i.opensAt.getTime()) || Number.isNaN(i.firstCloseAt.getTime())) throw new SaleError("Set when the sale opens and when the first lot closes")
  if (i.firstCloseAt <= i.opensAt) throw new SaleError("The first lot must close after the sale opens")
  if (!Number.isInteger(i.closeGapSeconds) || i.closeGapSeconds < 0 || i.closeGapSeconds > 3600) throw new SaleError("Close spacing must be 0 to 60 minutes")
  if (!Number.isInteger(i.softCloseSeconds) || i.softCloseSeconds < 0 || i.softCloseSeconds > 1800) throw new SaleError("Soft close must be 0 to 30 minutes")
}

export async function createSale(pool: Pool, adminId: string, input: SaleInput): Promise<string> {
  validateSale(input)
  const slug = await uniqueSlug(pool, "sale_events", input.name)
  const { rows } = await pool.query<{ id: string }>(
    `insert into sale_events (slug, name, description, opens_at, first_close_at, close_gap_seconds, soft_close_seconds, conditions, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [slug, input.name.trim(), input.description?.trim() || null, input.opensAt, input.firstCloseAt, input.closeGapSeconds,
     input.softCloseSeconds, input.conditions?.trim() || null, adminId],
  )
  await audit(pool, { actorId: adminId, action: "sale.create", targetType: "sale_event", targetId: rows[0].id })
  return rows[0].id
}

async function draftSale(db: Pool | PoolClient, saleId: string, lock = false) {
  const { rows } = await db.query<{ status: string }>(`select status from sale_events where id = $1 ${lock ? "for update" : ""}`, [saleId])
  if (!rows[0]) throw new SaleError("Sale not found")
  if (rows[0].status !== "draft") throw new SaleError("This sale is published; its lots and times can't be changed")
}

export async function updateSale(pool: Pool, adminId: string, saleId: string, input: SaleInput) {
  validateSale(input)
  await draftSale(pool, saleId)
  await pool.query(
    `update sale_events set name = $2, description = $3, opens_at = $4, first_close_at = $5, close_gap_seconds = $6,
            soft_close_seconds = $7, conditions = $8 where id = $1`,
    [saleId, input.name.trim(), input.description?.trim() || null, input.opensAt, input.firstCloseAt, input.closeGapSeconds,
     input.softCloseSeconds, input.conditions?.trim() || null],
  )
  await audit(pool, { actorId: adminId, action: "sale.update", targetType: "sale_event", targetId: saleId })
}

export async function setIncrements(pool: Pool, adminId: string, saleId: string, table: IncrementTable | null) {
  await draftSale(pool, saleId)
  if (table) validateIncrementTable(table)
  await pool.query(`update sale_events set increments = $2 where id = $1`, [saleId, table ? JSON.stringify(table) : null])
  await audit(pool, { actorId: adminId, action: "sale.increments", targetType: "sale_event", targetId: saleId })
}

function validatePrices(startCents: number, reserveCents: number | null) {
  if (!Number.isInteger(startCents) || startCents < 100_00 || startCents % 100 !== 0) throw new SaleError("Opening bid must be at least A$100, in whole dollars")
  if (reserveCents !== null && (!Number.isInteger(reserveCents) || reserveCents % 100 !== 0 || reserveCents < startCents)) {
    throw new SaleError("Reserve must be in whole dollars and not below the opening bid")
  }
}

export async function addLot(pool: Pool, adminId: string, saleId: string, lot: { horseId: string; startCents: number; reserveCents: number | null }) {
  validatePrices(lot.startCents, lot.reserveCents)
  const client = await pool.connect()
  try {
    await client.query("begin")
    await draftSale(client, saleId, true)
    const { rows: h } = await client.query<{ status: string; busy: boolean }>(
      `select h.status,
              exists (select 1 from lots l join sale_events se on se.id = l.sale_event_id
                       where l.horse_id = h.id and l.status <> 'withdrawn' and se.status not in ('closed', 'cancelled')) as busy
         from horses h where h.id = $1`,
      [lot.horseId],
    )
    if (!h[0]) throw new SaleError("Horse not found")
    if (h[0].status !== "published") throw new SaleError("Only approved listings can be entered in a sale")
    if (h[0].busy) throw new SaleError("That horse is already entered in a sale")
    const { rows } = await client.query<{ id: string }>(
      `insert into lots (sale_event_id, horse_id, lot_number, start_cents, reserve_cents)
       values ($1, $2, (select coalesce(max(lot_number), 0) + 1 from lots where sale_event_id = $1), $3, $4) returning id`,
      [saleId, lot.horseId, lot.startCents, lot.reserveCents],
    )
    await audit(client, { actorId: adminId, action: "lot.add", targetType: "sale_event", targetId: saleId, detail: { lotId: rows[0].id, ...lot } })
    await client.query("commit")
    return rows[0].id
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

export async function updateLotPrices(pool: Pool, adminId: string, lotId: string, startCents: number, reserveCents: number | null) {
  validatePrices(startCents, reserveCents)
  const { rows } = await pool.query<{ sale_event_id: string }>(`select sale_event_id from lots where id = $1`, [lotId])
  if (!rows[0]) throw new SaleError("Lot not found")
  await draftSale(pool, rows[0].sale_event_id)
  await pool.query(`update lots set start_cents = $2, reserve_cents = $3 where id = $1`, [lotId, startCents, reserveCents])
  await audit(pool, { actorId: adminId, action: "lot.prices", targetType: "lot", targetId: lotId, detail: { startCents, reserveCents } })
}

export async function removeLot(pool: Pool, adminId: string, lotId: string) {
  const client = await pool.connect()
  try {
    await client.query("begin")
    const { rows } = await client.query<{ sale_event_id: string; lot_number: number }>(`select sale_event_id, lot_number from lots where id = $1`, [lotId])
    if (!rows[0]) throw new SaleError("Lot not found")
    await draftSale(client, rows[0].sale_event_id, true)
    await client.query(`delete from lots where id = $1`, [lotId])
    await renumber(client, rows[0].sale_event_id)
    await audit(client, { actorId: adminId, action: "lot.remove", targetType: "lot", targetId: lotId })
    await client.query("commit")
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/** Moves a lot up or down one place in the catalogue. */
export async function moveLot(pool: Pool, adminId: string, lotId: string, direction: -1 | 1) {
  const client = await pool.connect()
  try {
    await client.query("begin")
    const { rows } = await client.query<{ sale_event_id: string; lot_number: number }>(`select sale_event_id, lot_number from lots where id = $1`, [lotId])
    if (!rows[0]) throw new SaleError("Lot not found")
    await draftSale(client, rows[0].sale_event_id, true)
    const target = rows[0].lot_number + direction
    const other = await client.query<{ id: string }>(`select id from lots where sale_event_id = $1 and lot_number = $2`, [rows[0].sale_event_id, target])
    if (other.rows[0]) {
      await client.query(`update lots set lot_number = 1000000 where id = $1`, [other.rows[0].id])
      await client.query(`update lots set lot_number = $2 where id = $1`, [lotId, target])
      await client.query(`update lots set lot_number = $2 where id = $1`, [other.rows[0].id, rows[0].lot_number])
    }
    await audit(client, { actorId: adminId, action: "lot.move", targetType: "lot", targetId: lotId, detail: { direction } })
    await client.query("commit")
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

async function renumber(client: PoolClient, saleId: string) {
  // Two passes keep the unique (sale, lot_number) constraint satisfied.
  await client.query(`update lots set lot_number = lot_number + 100000 where sale_event_id = $1`, [saleId])
  await client.query(
    `update lots l set lot_number = n.rn from (select id, row_number() over (order by lot_number) as rn from lots where sale_event_id = $1) n
      where l.id = n.id`,
    [saleId],
  )
}

/** Publishes a draft sale: fixes each lot's close time and creates it in the engine. */
export async function publishSale(pool: Pool, adminId: string, saleId: string, now = new Date()) {
  const client = await pool.connect()
  try {
    await client.query("begin")
    await draftSale(client, saleId, true)
    const { rows: s } = await client.query<{
      name: string
      slug: string
      opens_at: Date
      first_close_at: Date
      close_gap_seconds: number
      soft_close_seconds: number
      increments: IncrementTable | null
      conditions: string | null
    }>(`select name, slug, opens_at, first_close_at, close_gap_seconds, soft_close_seconds, increments, conditions from sale_events where id = $1`, [saleId])
    const sale = s[0]
    if (!sale.conditions?.trim()) throw new SaleError("Add the conditions of sale before publishing")
    if (sale.first_close_at <= now) throw new SaleError("The first close time has already passed")
    const { rows: lots } = await client.query<{ id: string; lot_number: number; start_cents: string; reserve_cents: string | null; owner: string; horse: string }>(
      `select l.id, l.lot_number, l.start_cents, l.reserve_cents, s.owner_user_id as owner, h.name as horse
         from lots l join horses h on h.id = l.horse_id join seller_accounts s on s.id = h.seller_account_id
        where l.sale_event_id = $1 order by l.lot_number`,
      [saleId],
    )
    if (lots.length === 0) throw new SaleError("Add at least one lot")
    const increments = sale.increments ?? DEFAULT_INCREMENTS
    const opensAt = new Date(sale.opens_at).getTime()
    const firstClose = new Date(sale.first_close_at).getTime()
    for (const [i, lot] of lots.entries()) {
      await createEngineLot(client, {
        config: {
          lotId: lot.id,
          currency: "AUD",
          startCents: Number(lot.start_cents),
          reserveCents: lot.reserve_cents === null ? null : Number(lot.reserve_cents),
          increments,
          softCloseMs: sale.soft_close_seconds * 1000,
          vendorId: lot.owner,
        },
        opensAt,
        closesAt: firstClose + i * sale.close_gap_seconds * 1000,
        saleEventId: saleId,
      })
    }
    await client.query(`update lots set status = 'scheduled' where sale_event_id = $1`, [saleId])
    await client.query(`update sale_events set status = 'scheduled', published_at = now() where id = $1`, [saleId])
    await audit(client, { actorId: adminId, action: "sale.publish", targetType: "sale_event", targetId: saleId, detail: { lots: lots.length } })
    for (const lot of lots) {
      await notify(client, {
        userId: lot.owner,
        kind: "lot_catalogued",
        title: `${lot.horse} is Lot ${lot.lot_number} in ${sale.name}`,
        body: `The catalogue for ${sale.name} is published. Share the link with your buyers.`,
        link: `/auctions/${lot.id}`,
        lotId: lot.id,
        dedupeKey: `lot_catalogued:${lot.id}`,
      })
    }
    await client.query("commit")
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/** SAL-4: before opening, by an admin or the lot's vendor, with a reason. */
export async function withdrawLot(pool: Pool, actor: { id: string; role: string }, lotId: string, reason: string) {
  if (!reason.trim()) throw new SaleError("Give a reason for withdrawing")
  const { rows } = await pool.query<{ owner: string; sale_status: string; status: string; horse: string; sale_id: string }>(
    `select s.owner_user_id as owner, se.status as sale_status, l.status, h.name as horse, se.id as sale_id
       from lots l join horses h on h.id = l.horse_id join seller_accounts s on s.id = h.seller_account_id
       join sale_events se on se.id = l.sale_event_id where l.id = $1`,
    [lotId],
  )
  const lot = rows[0]
  if (!lot) throw new SaleError("Lot not found")
  if (actor.role !== "admin" && actor.id !== lot.owner) throw new SaleError("Only the vendor or HarnessBid can withdraw this lot")
  if (lot.status === "withdrawn") throw new SaleError("Already withdrawn")
  if (lot.sale_status === "draft") throw new SaleError("The sale isn't published; remove the lot instead")
  const result = await runLotCommand(pool, lotId, { type: "withdraw", actorId: actor.id, reason })
  if (!result.ok) throw new SaleError("Bidding has opened on this lot; withdrawing now needs two HarnessBid approvers")
  await pool.query(`update lots set status = 'withdrawn', withdrawn_reason = $2, withdrawn_by = $3 where id = $1`, [lotId, reason.trim(), actor.id])
  await audit(pool, { actorId: actor.id, action: "lot.withdraw", targetType: "lot", targetId: lotId, detail: { reason } })
  // Tell anyone watching it.
  const watchers = await pool.query<{ user_id: string }>(`select user_id from watchlist where lot_id = $1`, [lotId])
  for (const w of watchers.rows) {
    await notify(pool, {
      userId: w.user_id,
      kind: "lot_withdrawn",
      title: `${lot.horse} has been withdrawn`,
      body: `${lot.horse} won't be offered in this sale.`,
      lotId,
      dedupeKey: `lot_withdrawn:${lotId}:${w.user_id}`,
    })
  }
}

/** Keeps sale status in step with its lots: scheduled -> live -> closed. Run by the worker. */
export async function syncSaleStatuses(pool: Pool) {
  await pool.query(
    `update sale_events se set status = 'live'
      where se.status = 'scheduled' and exists (select 1 from engine_lots e where e.sale_event_id = se.id and e.state->>'status' in ('open', 'paused'))`,
  )
  await pool.query(
    `update sale_events se set status = 'closed'
      where se.status in ('scheduled', 'live')
        and exists (select 1 from engine_lots e where e.sale_event_id = se.id)
        and not exists (select 1 from engine_lots e where e.sale_event_id = se.id and e.state->>'status' in ('scheduled', 'open', 'paused'))`,
  )
}

// ---------------------------------------------------------------------------
// Admin views

export interface AdminSaleSummary {
  id: string
  slug: string
  name: string
  status: string
  opensAt: string | null
  firstCloseAt: string | null
  lots: number
}

export async function listSales(pool: Pool): Promise<AdminSaleSummary[]> {
  const { rows } = await pool.query<AdminSaleSummary>(
    `select id, slug, name, status, opens_at::text as "opensAt", first_close_at::text as "firstCloseAt",
            (select count(*) from lots l where l.sale_event_id = se.id and l.status <> 'withdrawn')::int as lots
       from sale_events se order by coalesce(opens_at, created_at) desc`,
  )
  return rows
}

export interface AdminLot {
  id: string
  lotNumber: number
  horseId: string
  horseName: string
  seller: string
  startCents: number
  reserveCents: number | null
  status: string
  withdrawnReason: string | null
  state: LotState | null
}

export async function getSaleForAdmin(pool: Pool, saleId: string) {
  const { rows } = await pool.query(
    `select id, slug, name, description, status, opens_at as "opensAt", first_close_at as "firstCloseAt",
            close_gap_seconds as "closeGapSeconds", soft_close_seconds as "softCloseSeconds", conditions, increments
       from sale_events where id = $1`,
    [saleId],
  )
  if (!rows[0]) return null
  const lots = await pool.query<AdminLot>(
    `select l.id, l.lot_number as "lotNumber", h.id as "horseId", h.name as "horseName", s.display_name as seller,
            l.start_cents::float8 as "startCents", l.reserve_cents::float8 as "reserveCents", l.status,
            l.withdrawn_reason as "withdrawnReason", e.state
       from lots l join horses h on h.id = l.horse_id join seller_accounts s on s.id = h.seller_account_id
       left join engine_lots e on e.lot_id = l.id
      where l.sale_event_id = $1 order by l.lot_number`,
    [saleId],
  )
  return { ...rows[0], lots: lots.rows } as {
    id: string
    slug: string
    name: string
    description: string | null
    status: string
    opensAt: Date | null
    firstCloseAt: Date | null
    closeGapSeconds: number
    softCloseSeconds: number
    conditions: string | null
    increments: IncrementTable | null
    lots: AdminLot[]
  }
}

/** Approved horses not already entered in an open sale. */
export async function eligibleHorses(pool: Pool) {
  const { rows } = await pool.query<{ id: string; name: string; seller: string }>(
    `select h.id, h.name, s.display_name as seller from horses h join seller_accounts s on s.id = h.seller_account_id
      where h.status = 'published'
        and not exists (select 1 from lots l join sale_events se on se.id = l.sale_event_id
                         where l.horse_id = h.id and l.status <> 'withdrawn' and se.status not in ('closed', 'cancelled'))
      order by h.name`,
  )
  return rows
}
