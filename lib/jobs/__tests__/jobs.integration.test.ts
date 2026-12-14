/**
 * pg-boss job queue against a real Postgres (skipped without HARNESSBID_TEST_DATABASE_URL).
 * Uses its own pg-boss schema, dropped at the start, so runs don't see each other's jobs.
 */
import { randomUUID } from "node:crypto"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { DEFAULT_INCREMENTS } from "@/lib/auction/increments"
import { createEngineLot, placeBid, runLotCommand } from "@/lib/auction/store"
import { createLotRow, createSaleFixture, dbNow, registerBidder, resetDatabase, TEST_DATABASE_URL, type SaleFixture } from "@/lib/auction/__tests__/pg-harness"
import { enqueueLotEvents } from "@/lib/notify/lot-notifier"
import { deliverEmail, enqueuePendingEmails, type EmailTransport } from "@/lib/notify/send"
import { QUEUES, startBoss, type PgBoss } from "../boss"
import { emailEnqueuer, lotEventEnqueuer, startJobWorkers } from "../handlers"

const url = TEST_DATABASE_URL
const SCHEMA = "pgboss_test"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor<T>(check: () => Promise<T | null | undefined | false>, ms = 15_000): Promise<T> {
  const until = Date.now() + ms
  for (;;) {
    const v = await check()
    if (v) return v
    if (Date.now() > until) throw new Error("timed out waiting")
    await sleep(200)
  }
}

describe.skipIf(!url)("job queue (pg-boss, Postgres)", () => {
  let pool: Pool
  let boss: PgBoss
  let f: SaleFixture
  const outbox: { to: string; subject: string }[] = []
  const transport: EmailTransport = {
    async send(m) {
      outbox.push({ to: m.to, subject: m.subject })
    },
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 10 })
    await resetDatabase(pool)
    await pool.query(`drop schema if exists ${SCHEMA} cascade`)
    boss = await startBoss({ connectionString: url, schema: SCHEMA, max: 4 })
    f = await createSaleFixture(pool)
  }, 30_000)

  afterAll(async () => {
    await boss?.stop({ graceful: false, timeout: 2_000 }).catch(() => undefined)
    await pool?.end()
  })

  async function outbidScenario() {
    const lotId = await createLotRow(pool, f)
    const now = await dbNow(pool)
    await createEngineLot(pool, {
      config: { lotId, currency: "AUD", startCents: 1000_00, reserveCents: null, increments: DEFAULT_INCREMENTS, softCloseMs: 0, vendorId: f.vendorId },
      opensAt: now - 1000,
      closesAt: now + 600_000,
      saleEventId: f.saleId,
    })
    await runLotCommand(pool, lotId, { type: "open" })
    const [a, b] = [await registerBidder(pool, f.saleId), await registerBidder(pool, f.saleId)]
    await placeBid(pool, { lotId, bidderId: a, maxCents: 1500_00, idempotencyKey: randomUUID() })
    await placeBid(pool, { lotId, bidderId: b, maxCents: 2500_00, idempotencyKey: randomUUID() })
    return { lotId, a, b }
  }

  it("configures retries with backoff and a dead-letter queue", async () => {
    expect(await boss.getQueue(QUEUES.email)).toMatchObject({ retryLimit: 12, retryBackoff: true, deadLetter: QUEUES.emailDead })
    expect(await boss.getQueue(QUEUES.lotEvent)).toMatchObject({ retryLimit: 10, retryBackoff: true, deadLetter: QUEUES.lotEventDead })
  })

  it("queues nothing if the cursor transaction rolls back", async () => {
    await outbidScenario()
    const before = await boss.findJobs(QUEUES.lotEvent)
    const enqueue = lotEventEnqueuer(boss)
    await expect(
      enqueueLotEvents(pool, async (client, ids) => {
        await enqueue(client, ids)
        throw new Error("crash after queueing")
      }, { settleMs: 0 }),
    ).rejects.toThrow("crash after queueing")
    expect((await boss.findJobs(QUEUES.lotEvent)).length).toBe(before.length)
    // The cursor didn't move either, so the next pass queues the same events.
    expect(await enqueueLotEvents(pool, enqueue, { settleMs: 0 })).toBeGreaterThan(0)
    expect((await boss.findJobs(QUEUES.lotEvent)).length).toBeGreaterThan(before.length)
  })

  it("delivers an outbid alert and its email through the queue", async () => {
    const { a } = await outbidScenario()
    while ((await enqueueLotEvents(pool, lotEventEnqueuer(boss), { settleMs: 0 })) > 0) {
      // drain
    }
    await startJobWorkers(boss, pool, transport)

    await waitFor(async () => {
      const { rows } = await pool.query(`select 1 from notifications where user_id = $1 and kind = 'outbid'`, [a])
      return rows.length > 0
    })
    const { rows: mail } = await pool.query<{ to_address: string }>(`select u.email as to_address from "user" u where u.id = $1`, [a])

    expect(await enqueuePendingEmails(pool, emailEnqueuer(boss))).toBeGreaterThan(0)
    // Queued rows aren't queued twice.
    expect(await enqueuePendingEmails(pool, emailEnqueuer(boss))).toBe(0)
    await waitFor(async () => outbox.find((m) => m.to === mail[0].to_address && /outbid/i.test(m.subject)))
    await waitFor(async () => {
      const { rows } = await pool.query(`select count(*)::int as n from email_outbox where sent_at is null`)
      return rows[0].n === 0
    })
  }, 30_000)

  it("a failed send is recorded and thrown, so the queue retries it; a retry never sends twice", async () => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into email_outbox (to_address, subject, body_text) values ('x@example.test', 'Test', 'Body') returning id::text`,
    )
    const id = rows[0].id
    const failing: EmailTransport = { send: async () => Promise.reject(new Error("provider down")) }
    await expect(deliverEmail(pool, failing, id)).rejects.toThrow("provider down")
    const after = await pool.query(`select attempts, last_error, sent_at from email_outbox where id = $1`, [id])
    expect(after.rows[0]).toMatchObject({ attempts: 1, last_error: "provider down", sent_at: null })

    const sent: string[] = []
    const ok: EmailTransport = { send: async (m) => void sent.push(m.to) }
    expect(await deliverEmail(pool, ok, id)).toBe("sent")
    expect(await deliverEmail(pool, ok, id)).toBe("already_sent")
    expect(sent).toEqual(["x@example.test"])
  })
})
