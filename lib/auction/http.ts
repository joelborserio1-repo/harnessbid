/**
 * Framework-neutral HTTP handlers for the engine, used by the Next.js route
 * handlers in app/api/lots. Kept here so they can be tested without Next.
 */
import type { Pool } from "pg"
import { z } from "zod"
import { publicView } from "./engine"
import type { Authenticate } from "./auth"
import { IdempotencyConflictError, LotNotFoundError, placeBid, readLot } from "./store"

export interface HttpDeps {
  pool: Pool
  authenticate: Authenticate
  now?: () => number
}

export const STEP_UP_ABOVE_CENTS = 50_000_00
export const STEP_UP_WINDOW_MS = 15 * 60_000
export const BIDDER_LIMIT = { count: 8, seconds: 10 }
export const LOT_LIMIT = { count: 120, seconds: 1 }

async function rateLimited(pool: Pool, lotId: string, bidderId: string): Promise<string | null> {
  const { rows } = await pool.query<{ bidder: string; lot: string }>(
    `select
       count(*) filter (where bidder_id = $2 and created_at > now() - make_interval(secs => $3)) as bidder,
       count(*) filter (where lot_id = $1 and created_at > now() - make_interval(secs => $4)) as lot
     from bid_commands
     where created_at > now() - make_interval(secs => greatest($3, $4)::double precision)
       and (bidder_id = $2 or lot_id = $1)`,
    [lotId, bidderId, BIDDER_LIMIT.seconds, LOT_LIMIT.seconds],
  )
  if (Number(rows[0].bidder) >= BIDDER_LIMIT.count) return "Too many bids from this account; wait a few seconds"
  if (Number(rows[0].lot) >= LOT_LIMIT.count) return "This lot is very busy; try again in a moment"
  return null
}

const uuid = z.string().uuid()
const bidBody = z.object({ maxCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict()

const STATUS_FOR_REASON: Record<string, number> = {
  lot_not_open: 409,
  lot_closed: 409,
  too_early: 409,
  must_raise_maximum: 409,
  below_minimum: 422,
  invalid_amount: 422,
  over_limit: 403,
  not_approved: 403,
  vendor_connected: 403,
}

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  })
}

/** POST /api/lots/:lotId/bids  body {"maxCents": number}, header Idempotency-Key: <uuid> */
export async function handlePlaceBid(request: Request, lotId: string, deps: HttpDeps): Promise<Response> {
  const viewer = await deps.authenticate(request)
  if (!viewer) return json(401, { error: "unauthenticated" })
  const bidderId = viewer.userId
  if (!uuid.safeParse(lotId).success) return json(404, { error: "lot_not_found" })
  if (!viewer.mfaEnabled) {
    return json(403, { error: "mfa_required", detail: "Set up an authenticator app before bidding" })
  }

  const key = request.headers.get("idempotency-key")
  if (!key || !uuid.safeParse(key).success) {
    return json(400, { error: "idempotency_key_required", detail: "Send a new UUID in the Idempotency-Key header for each bid" })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json(400, { error: "invalid_json" })
  }
  const parsed = bidBody.safeParse(body)
  if (!parsed.success) return json(400, { error: "invalid_body", detail: parsed.error.issues.map((i) => i.message) })

  // Step-up (ACC-3): large bids need a recent sign-in, which includes the two-factor code.
  const now = deps.now?.() ?? Date.now()
  if (parsed.data.maxCents > STEP_UP_ABOVE_CENTS && now - viewer.signedInAt > STEP_UP_WINDOW_MS) {
    return json(403, { error: "step_up_required", detail: "Sign in again to bid over A$50,000" })
  }

  // Rate limits (BID-5), counted in Postgres so they hold across app servers.
  const limited = await rateLimited(deps.pool, lotId, bidderId)
  if (limited) return json(429, { error: "rate_limited", detail: limited }, { "retry-after": "5" })

  try {
    const result = await placeBid(deps.pool, {
      lotId,
      bidderId,
      maxCents: parsed.data.maxCents,
      idempotencyKey: key,
    })
    if (result.ok) return json(result.duplicate ? 200 : 201, result)
    return json(STATUS_FOR_REASON[result.reason ?? ""] ?? 409, result)
  } catch (error) {
    if (error instanceof LotNotFoundError) return json(404, { error: "lot_not_found" })
    if (error instanceof IdempotencyConflictError) return json(409, { error: "idempotency_key_reused" })
    throw error
  }
}

/** GET /api/lots/:lotId  Public lot state; `youLead` is set when a valid token is sent. */
export async function handleGetLot(request: Request, lotId: string, deps: HttpDeps): Promise<Response> {
  if (!uuid.safeParse(lotId).success) return json(404, { error: "lot_not_found" })
  try {
    const state = await readLot(deps.pool, lotId)
    const viewer = await deps.authenticate(request).catch(() => null)
    // serverNow lets the browser correct its countdown without the SSE stream.
    return json(200, { ...publicView(state, viewer?.userId), serverNow: Date.now() })
  } catch (error) {
    if (error instanceof LotNotFoundError) return json(404, { error: "lot_not_found" })
    throw error
  }
}
