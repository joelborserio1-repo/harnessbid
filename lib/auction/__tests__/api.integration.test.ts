/** Bid API, outbox relay and scheduler against Postgres. Same setup as store.integration.test.ts. */
import { randomUUID } from "node:crypto"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { handleGetLot, handlePlaceBid, type HttpDeps } from "../http"
import { DEFAULT_INCREMENTS } from "../increments"
import { relayOutbox, type OutboxMessage } from "../relay"
import { runScheduler } from "../scheduler"
import { createEngineLot, readLot } from "../store"
import { createLotRow, createSaleFixture, dbNow, registerBidder, resetDatabase, TEST_DATABASE_URL, type SaleFixture } from "./pg-harness"

describe.skipIf(!TEST_DATABASE_URL)("bid API, relay and scheduler (Postgres)", () => {
  let pool: Pool
  let deps: HttpDeps
  let fixture: SaleFixture

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 10 })
    await resetDatabase(pool)
    fixture = await createSaleFixture(pool)
    // Test auth: the bearer token is the user id.
    deps = {
      pool,
      authenticate: async (req) => {
        const userId = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1]
        if (!userId) return null
        return { userId, mfaEnabled: !userId.startsWith("00000000"), signedInAt: Date.now() - (req.headers.has("x-stale") ? 3_600_000 : 0) }
      },
    }
  })

  afterAll(async () => {
    await pool?.end()
  })

  async function lot(opts: { opensInMs?: number; closesInMs?: number } = {}) {
    const lotId = await createLotRow(pool, fixture)
    const now = await dbNow(pool)
    await createEngineLot(pool, {
      config: {
        lotId,
        currency: "AUD",
        startCents: 1000_00,
        reserveCents: null,
        increments: DEFAULT_INCREMENTS,
        softCloseMs: 0,
        vendorId: fixture.vendorId,
      },
      opensAt: now + (opts.opensInMs ?? -1000),
      closesAt: now + (opts.closesInMs ?? 600_000),
      saleEventId: fixture.saleId,
    })
    return lotId
  }

  async function bidder() {
    return registerBidder(pool, fixture.saleId, { limitCents: 1_000_000_00 })
  }

  function bidRequest(userId: string | null, body: unknown, key: string | null = randomUUID(), extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { "content-type": "application/json", ...extra }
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

  it("POST /bids: MFA required, step-up over A$50,000, per-bidder rate limit", async () => {
    const lotId = await lot()
    await runScheduler(pool)
    const noMfa = "00000000-0000-4000-8000-000000000001"
    const r1 = await handlePlaceBid(bidRequest(noMfa, { maxCents: 2000_00 }), lotId, deps)
    expect(r1.status).toBe(403)
    expect(await r1.json()).toMatchObject({ error: "mfa_required" })

    const a = await bidder()
    const stale = await handlePlaceBid(bidRequest(a, { maxCents: 60_000_00 }, randomUUID(), { "x-stale": "1" }), lotId, deps)
    expect(stale.status).toBe(403)
    expect(await stale.json()).toMatchObject({ error: "step_up_required" })
    expect((await handlePlaceBid(bidRequest(a, { maxCents: 60_000_00 }), lotId, deps)).status).toBe(201)

    const statuses: number[] = []
    for (let i = 0; i < 10; i++) {
      statuses.push((await handlePlaceBid(bidRequest(a, { maxCents: (61_000 + i * 1000) * 100 }), lotId, deps)).status)
    }
    expect(statuses).toContain(429)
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
