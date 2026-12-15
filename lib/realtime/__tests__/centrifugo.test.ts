/**
 * Centrifugo publisher against a stand-in HTTP server (no Centrifugo needed), plus the
 * outbox relay's retry behaviour against Postgres when HARNESSBID_TEST_DATABASE_URL is set.
 */
import http from "node:http"
import type { AddressInfo } from "node:net"
import { Pool } from "pg"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { relayOutbox } from "@/lib/auction/relay"
import { resetDatabase, TEST_DATABASE_URL } from "@/lib/auction/__tests__/pg-harness"
import { CentrifugoError, centrifugoPublisher, fanoutPublisher } from "../centrifugo"

interface Seen {
  path: string
  key: string | undefined
  body: { commands: { publish: { channel: string; data: unknown } }[] }
}

let server: http.Server
let base = ""
const seen: Seen[] = []
let reply: (body: Seen["body"]) => { status: number; json?: unknown; delayMs?: number } = (body) => ({
  status: 200,
  json: { replies: body.commands.map(() => ({ publish: {} })) },
})

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (c) => (raw += c))
    req.on("end", () => {
      const body = JSON.parse(raw || "{}")
      seen.push({ path: req.url ?? "", key: req.headers["x-api-key"] as string | undefined, body })
      const r = reply(body)
      setTimeout(() => {
        res.writeHead(r.status, { "content-type": "application/json" })
        res.end(r.json === undefined ? "" : JSON.stringify(r.json))
      }, r.delayMs ?? 0)
    })
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => new Promise<void>((r) => server.close(() => r())))

beforeEach(() => {
  seen.length = 0
  reply = (body) => ({ status: 200, json: { replies: body.commands.map(() => ({ publish: {} })) } })
})

const msgs = [
  { id: "1", topic: "lot:a", payload: { seq: 3, priceCents: 150000 } },
  { id: "2", topic: "lot:b", payload: { seq: 9, priceCents: 90000 } },
]

describe("centrifugo publisher", () => {
  it("publishes a batch with the API key", async () => {
    await centrifugoPublisher({ apiUrl: `${base}/`, apiKey: "secret" }).publish(msgs)
    expect(seen).toHaveLength(1)
    expect(seen[0].path).toBe("/api/batch")
    expect(seen[0].key).toBe("secret")
    expect(seen[0].body.commands).toEqual([
      { publish: { channel: "lot:a", data: { seq: 3, priceCents: 150000 } } },
      { publish: { channel: "lot:b", data: { seq: 9, priceCents: 90000 } } },
    ])
  })

  it("sends nothing for an empty batch", async () => {
    await centrifugoPublisher({ apiUrl: base, apiKey: "k" }).publish([])
    expect(seen).toHaveLength(0)
  })

  it("fails on an HTTP error, a per-message error, or a malformed reply", async () => {
    const p = centrifugoPublisher({ apiUrl: base, apiKey: "k" })
    reply = () => ({ status: 503 })
    await expect(p.publish(msgs)).rejects.toThrow(/HTTP 503/)
    reply = () => ({ status: 200, json: { replies: [{ publish: {} }, { error: { code: 102, message: "unknown channel" } }] } })
    await expect(p.publish(msgs)).rejects.toThrow(/102 unknown channel/)
    reply = () => ({ status: 200, json: { replies: [] } })
    await expect(p.publish(msgs)).rejects.toBeInstanceOf(CentrifugoError)
  })

  it("times out a hung server", async () => {
    reply = (body) => ({ status: 200, json: { replies: body.commands.map(() => ({})) }, delayMs: 500 })
    await expect(centrifugoPublisher({ apiUrl: base, apiKey: "k", timeoutMs: 100 }).publish(msgs)).rejects.toThrow()
  })

  it("fanout publishes to each in order and stops at the first failure", async () => {
    const order: string[] = []
    const ok = (name: string) => ({ publish: async () => void order.push(name) })
    const bad = { publish: async () => Promise.reject(new Error("down")) }
    await fanoutPublisher(ok("notify"), ok("centrifugo")).publish(msgs)
    expect(order).toEqual(["notify", "centrifugo"])
    await expect(fanoutPublisher(ok("notify"), bad).publish(msgs)).rejects.toThrow("down")
  })
})

describe.skipIf(!TEST_DATABASE_URL)("outbox relay with Centrifugo (Postgres)", () => {
  let pool: Pool
  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 4 })
    await resetDatabase(pool)
  })
  afterAll(async () => {
    await pool?.end()
  })

  it("leaves messages unpublished while Centrifugo fails, then delivers them", async () => {
    await pool.query(`insert into engine_outbox (topic, payload) values ('lot:x', '{"seq":1}'), ('lot:x', '{"seq":2}')`)
    const p = centrifugoPublisher({ apiUrl: base, apiKey: "k" })
    reply = () => ({ status: 500 })
    await expect(relayOutbox(pool, p)).rejects.toThrow()
    const pending = await pool.query(`select count(*)::int as n from engine_outbox where published_at is null`)
    expect(pending.rows[0].n).toBe(2)

    reply = (body) => ({ status: 200, json: { replies: body.commands.map(() => ({ publish: {} })) } })
    expect(await relayOutbox(pool, p)).toBe(2)
    const after = await pool.query(`select count(*)::int as n from engine_outbox where published_at is null`)
    expect(after.rows[0].n).toBe(0)
    expect(seen.at(-1)!.body.commands.map((c) => (c.publish.data as { seq: number }).seq)).toEqual([1, 2])
  })
})
