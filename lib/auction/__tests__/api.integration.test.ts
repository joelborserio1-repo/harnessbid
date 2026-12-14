/** Bid API, outbox relay and scheduler against Postgres. Same setup as store.integration.test.ts. */
import { randomUUID } from "node:crypto"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { handleGetLot, handlePlaceBid, type HttpDeps } from "../http"
import { DEFAULT_INCREMENTS } from "../increments"
import { relayOutbox, type OutboxMessage } from "../relay"
import { runScheduler } from "../scheduler"
import { createEngineLot, readLot } from "../store"
import { dbNow, resetEngineSchema, TEST_DATABASE_URL } from "./pg-harness"

describe.skipIf(!TEST_DATABASE_URL)("bid API, relay and scheduler (Postgres)", () => {
  let pool: Pool
  let deps: HttpDeps
  const saleId = randomUUID()

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 10 })
    await resetEngineSchema(pool)
    // Test auth: the bearer token is the user id.
    deps = {
      pool,
      authenticate: async (req) => /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? null,
    }
  })

  afterAll(async () => {
    await pool?.end()
  })

  async function lot(opts: { opensInMs?: number; closesInMs?: number } = {}) {
    const lotId = randomUUID()
    const now = await dbNow(pool)
    await createEngineLot(pool, {
      config: {
        lotId,
        currency: "AUD",
        startCents: 1000_00,
        reserveCents: null,
        increments: DEFAULT_INCREMENTS,
        softCloseMs: 0,
        vendorId: randomUUID(),
      },
      opensAt: now + (opts.opensInMs ?? -1000),
      closesAt: now + (opts.closesInMs ?? 600_000),
      saleEventId: saleId,
    })
    return lotId
  }

  async function bidder() {
    const id = randomUUID()
    await pool.query(
      `insert into public.sale_registrations (sale_event_id, profile_id, status, limit_cents) values ($1, $2, 'approved', 100000000)`,
      [saleId, id],
    )
    return id
  }

  function bidRequest(userId: string | null, body: unknown, key: string | null = randomUUID()) {
    const headers: Record<string, string> = { "content-type": "application/json" }
    if (userId) headers.authorization = `Bearer ${userId}`
    if (key) headers["idempotency-key"] = key
    return new Request("http://test/api/lots/x/bids", { method: "POST", headers, body: JSON.stringify(body) })
  }

  it("scheduler opens due lots and leaves future ones alone", async () => {
    const due = await lot()
    const future = await lot({ opensInMs: 60_000 })
    const { opened } = await runScheduler(pool)
    expect(opened).toContain(due)
    expect(opened).not.toContain(future)
    expect((await readLot(pool, future)).status).toBe("scheduled")
  })

  it("POST /bids: auth, validation, acceptance and rule rejections", async () => {
    const lotId = await lot()
    await runScheduler(pool)
    const a = await bidder()

    expect((await handlePlaceBid(bidRequest(null, { maxCents: 2000_00 }), lotId, deps)).status).toBe(401)
    expect((await handlePlaceBid(bidRequest(a, { maxCents: 2000_00 }, null), lotId, deps)).status).toBe(400)
    expect((await handlePlaceBid(bidRequest(a, { maxCents: "lots" }), lotId, deps)).status).toBe(400)
    expect((await handlePlaceBid(bidRequest(a, { maxCents: 2000_00, extra: 1 }), lotId, deps)).status).toBe(400)
    expect((await handlePlaceBid(bidRequest(a, { maxCents: 2000_00 }), "not-a-uuid", deps)).status).toBe(404)
    expect((await handlePlaceBid(bidRequest(a, { maxCents: 2000_00 }), randomUUID(), deps)).status).toBe(404)

    const ok = await handlePlaceBid(bidRequest(a, { maxCents: 2000_00 }), lotId, deps)
    expect(ok.status).toBe(201)
    expect(await ok.json()).toMatchObject({ ok: true, lot: { priceCents: 1000_00, youLead: true } })

    const unregistered = await handlePlaceBid(bidRequest(randomUUID(), { maxCents: 3000_00 }), lotId, deps)
    expect(unregistered.status).toBe(403)
    expect(await unregistered.json()).toMatchObject({ reason: "not_approved" })

    const b = await bidder()
    const low = await handlePlaceBid(bidRequest(b, { maxCents: 1000_00 }), lotId, deps)
    expect(low.status).toBe(422)
  })

  it("POST /bids: retries replay, a key reused by someone else is refused", async () => {
    const lotId = await lot()
    await runScheduler(pool)
    const a = await bidder()
    const b = await bidder()
    const key = randomUUID()
    expect((await handlePlaceBid(bidRequest(a, { maxCents: 2000_00 }, key), lotId, deps)).status).toBe(201)
    const retry = await handlePlaceBid(bidRequest(a, { maxCents: 2000_00 }, key), lotId, deps)
    expect(retry.status).toBe(200)
    expect(await retry.json()).toMatchObject({ duplicate: true })
    expect((await handlePlaceBid(bidRequest(b, { maxCents: 2000_00 }, key), lotId, deps)).status).toBe(409)
  })

  it("GET /lot never exposes maximums or other bidders", async () => {
    const lotId = await lot()
    await runScheduler(pool)
    const a = await bidder()
    await handlePlaceBid(bidRequest(a, { maxCents: 9000_00 }), lotId, deps)
    const res = await handleGetLot(new Request("http://test", { headers: { authorization: `Bearer ${a}` } }), lotId, deps)
    const body = await res.json()
    expect(body).toMatchObject({ status: "open", priceCents: 1000_00, youLead: true })
    expect(JSON.stringify(body)).not.toContain("900000")
    expect(JSON.stringify(body)).not.toContain(a)
  })

  it("relay publishes each committed update once, without maximums, and retries on failure", async () => {
    // Drain anything from earlier tests.
    while ((await relayOutbox(pool, { publish: async () => undefined })) > 0) {}

    const lotId = await lot()
    await runScheduler(pool)
    const a = await bidder()
    await handlePlaceBid(bidRequest(a, { maxCents: 7000_00 }), lotId, deps)

    await expect(
      relayOutbox(pool, {
        publish: async () => {
          throw new Error("realtime down")
        },
      }),
    ).rejects.toThrow(/realtime down/)

    const sent: OutboxMessage[] = []
    const count = await relayOutbox(pool, { publish: async (m) => void sent.push(...m) })
    expect(count).toBe(2) // lot opened, bid accepted
    expect(sent.every((m) => m.topic === `lot:${lotId}`)).toBe(true)
    expect(JSON.stringify(sent)).not.toContain("700000")
    expect(JSON.stringify(sent)).not.toContain(a)
    expect(await relayOutbox(pool, { publish: async () => undefined })).toBe(0)
  })

  it("scheduler closes lots at their close time", async () => {
    const lotId = await lot({ closesInMs: 800 })
    await runScheduler(pool)
    const a = await bidder()
    await handlePlaceBid(bidRequest(a, { maxCents: 2000_00 }), lotId, deps)
    expect((await runScheduler(pool)).closed).not.toContain(lotId)
    await new Promise((r) => setTimeout(r, 1000))
    expect((await runScheduler(pool)).closed).toContain(lotId)
    expect(await readLot(pool, lotId)).toMatchObject({ status: "closed", outcome: "sold", priceCents: 1000_00 })
  })
})
