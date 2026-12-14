/**
 * Sale-day watchdog. If the database or the real-time path degrades, it pauses every open
 * lot and, once things have been healthy for a while, resumes them. The engine extends
 * each close by the length of the pause, so nobody loses bidding time to a fault.
 *
 * Faults it detects:
 *   - database_unavailable: heartbeats failed for longer than `outageMs`. Detected on
 *     recovery; the pause is backdated to the last good heartbeat, so the close is
 *     extended by the whole outage.
 *   - database_slow: heartbeat round trips over `slowDbMs`, `slowChecks` times in a row.
 *   - realtime_delayed: the oldest unpublished outbox message is older than `relayLagMs`.
 *
 * Every worker runs one (each step is idempotent), before the scheduler in each tick.
 * Only lots the watchdog paused are resumed by it; an auctioneer's pause is left alone.
 */
import { hostname } from "node:os"
import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import { pauseLot, runLotCommand } from "../auction/store"
import { WATCHDOG_ACTOR_ID } from "../auction/types"

export type IncidentReason = "database_unavailable" | "database_slow" | "realtime_delayed"

export interface WatchdogConfig {
  outageMs: number
  slowDbMs: number
  slowChecks: number
  relayLagMs: number
  resumeAfterMs: number
  /** A heartbeat that takes longer than this counts as a failure. */
  heartbeatTimeoutMs: number
}

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v > 0 ? v : fallback
}

export const DEFAULT_WATCHDOG_CONFIG: WatchdogConfig = {
  outageMs: num("WATCHDOG_OUTAGE_MS", 10_000),
  slowDbMs: num("WATCHDOG_SLOW_DB_MS", 2_000),
  slowChecks: num("WATCHDOG_SLOW_CHECKS", 3),
  relayLagMs: num("WATCHDOG_RELAY_LAG_MS", 15_000),
  resumeAfterMs: num("WATCHDOG_RESUME_AFTER_MS", 60_000),
  heartbeatTimeoutMs: num("WATCHDOG_HEARTBEAT_TIMEOUT_MS", 5_000),
}

const REASON_TEXT: Record<IncidentReason, string> = {
  database_unavailable: "Platform check: the database was unavailable",
  database_slow: "Platform check: the database is responding slowly",
  realtime_delayed: "Platform check: live updates are delayed",
}

export interface Incident {
  id: string
  reason: IncidentReason
  startedAt: number
}

export interface WatchdogTick {
  db: "up" | "down"
  latencyMs: number | null
  faults: IncidentReason[]
  incident: Incident | null
  paused: string[]
  resumed: string[]
  resolvedIncident: string | null
}

export class Watchdog {
  readonly nodeId: string
  private readonly startedAt = new Date()
  /** Database clock at the last successful heartbeat. */
  private lastOkDbMs: number | null = null
  private failing = false
  private slowStreak = 0
  private healthySince: number | null = null
  private incident: Incident | null = null
  private readonly kind: "worker" | "web"

  constructor(
    private readonly pool: Pool,
    private readonly config: WatchdogConfig = DEFAULT_WATCHDOG_CONFIG,
    opts: { nodeId?: string; kind?: "worker" | "web" } = {},
  ) {
    this.nodeId = opts.nodeId ?? `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`
    this.kind = opts.kind ?? "worker"
  }

  /** True while an incident is open; the scheduler holds lot openings meanwhile. */
  get incidentOpen(): boolean {
    return this.incident !== null
  }

  async tick(): Promise<WatchdogTick> {
    const result: WatchdogTick = { db: "down", latencyMs: null, faults: [], incident: null, paused: [], resumed: [], resolvedIncident: null }

    const started = performance.now()
    let beat: { nowMs: number; prevMs: number | null }
    try {
      beat = await this.heartbeat()
    } catch {
      this.failing = true
      this.healthySince = null
      result.incident = this.incident
      return result
    }
    const latencyMs = Math.round(performance.now() - started)
    result.db = "up"
    result.latencyMs = latencyMs

    // Recovering from failed heartbeats: was it long enough to count as an outage?
    let outageSince: number | null = null
    if (this.failing) {
      const lastGood = this.lastOkDbMs ?? beat.prevMs
      if (lastGood !== null && beat.nowMs - lastGood > this.config.outageMs) outageSince = lastGood
      this.failing = false
    }
    this.lastOkDbMs = beat.nowMs

    this.slowStreak = latencyMs > this.config.slowDbMs ? this.slowStreak + 1 : 0
    if (this.slowStreak >= this.config.slowChecks) result.faults.push("database_slow")
    if ((await this.relayLagMs()) > this.config.relayLagMs) result.faults.push("realtime_delayed")
    if (outageSince !== null) result.faults.unshift("database_unavailable")

    this.incident = await this.loadOpenIncident()

    if (result.faults.length) {
      this.healthySince = null
      if (!this.incident) {
        const reason = result.faults[0]
        this.incident = await this.openIncident(reason, outageSince ?? beat.nowMs)
      }
      // Outage: backdate to when it began. Otherwise pause from now.
      const from = outageSince ?? undefined
      result.paused = await this.pauseOpenLots(this.incident, from)
    } else if (this.incident) {
      // New lots can't open during an incident, but pause any that slipped through.
      result.paused = await this.pauseOpenLots(this.incident)
      this.healthySince ??= beat.nowMs
      if (beat.nowMs - this.healthySince >= this.config.resumeAfterMs) {
        result.resumed = await this.resumeWatchdogLots()
        await this.pool.query(`update public.platform_incidents set resolved_at = now() where id = $1 and resolved_at is null`, [
          this.incident.id,
        ])
        result.resolvedIncident = this.incident.id
        this.incident = null
        this.healthySince = null
      }
    } else {
      this.healthySince = null
    }

    result.incident = this.incident
    return result
  }

  private async heartbeat(): Promise<{ nowMs: number; prevMs: number | null }> {
    const query = this.pool.query<{ now_ms: string; prev_ms: string | null }>(
      `with prev as (select seen_at from public.system_heartbeats where node_id = $1)
       insert into public.system_heartbeats (node_id, kind, started_at, seen_at, info)
       values ($1, $2, $3, clock_timestamp(), $4)
       on conflict (node_id) do update set seen_at = excluded.seen_at, info = excluded.info
       returning (extract(epoch from seen_at) * 1000)::bigint as now_ms,
                 (select (extract(epoch from seen_at) * 1000)::bigint from prev) as prev_ms`,
      [this.nodeId, this.kind, this.startedAt, { pid: process.pid, incident: this.incident?.id ?? null }],
    )
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("heartbeat timed out")), this.config.heartbeatTimeoutMs)
    })
    try {
      const { rows } = await Promise.race([query, timeout])
      return { nowMs: Number(rows[0].now_ms), prevMs: rows[0].prev_ms === null ? null : Number(rows[0].prev_ms) }
    } finally {
      clearTimeout(timer)
      query.catch(() => undefined)
    }
  }

  private async relayLagMs(): Promise<number> {
    const { rows } = await this.pool.query<{ lag_ms: string | null }>(
      `select (extract(epoch from clock_timestamp() - min(created_at)) * 1000)::bigint as lag_ms
         from public.engine_outbox where published_at is null`,
    )
    return rows[0]?.lag_ms ? Number(rows[0].lag_ms) : 0
  }

  private async loadOpenIncident(): Promise<Incident | null> {
    const { rows } = await this.pool.query<{ id: string; reason: IncidentReason; started_ms: string }>(
      `select id::text, reason, (extract(epoch from started_at) * 1000)::bigint as started_ms
         from public.platform_incidents where resolved_at is null`,
    )
    return rows[0] ? { id: rows[0].id, reason: rows[0].reason, startedAt: Number(rows[0].started_ms) } : null
  }

  private async openIncident(reason: IncidentReason, startedAt: number): Promise<Incident> {
    await this.pool.query(
      `insert into public.platform_incidents (reason, started_at, detail)
       values ($1, to_timestamp($2 / 1000.0), $3)
       on conflict ((true)) where resolved_at is null do nothing`,
      [reason, startedAt, `Detected by ${this.nodeId}`],
    )
    // Another worker may have opened it first; use whichever is open.
    const incident = await this.loadOpenIncident()
    if (!incident) throw new Error("Could not open platform incident")
    return incident
  }

  private async pauseOpenLots(incident: Incident, effectiveFrom?: number): Promise<string[]> {
    const { rows } = await this.pool.query<{ lot_id: string }>(
      `select lot_id::text from public.engine_lots where state->>'status' = 'open' order by lot_id`,
    )
    const paused: string[] = []
    for (const { lot_id } of rows) {
      const r = await pauseLot(this.pool, lot_id, { actorId: WATCHDOG_ACTOR_ID, reason: REASON_TEXT[incident.reason], effectiveFrom })
      // Rejected: already paused by someone else, or (outage) its close fell before the
      // outage began, so the scheduler closes it as normal.
      if (r.ok) paused.push(lot_id)
    }
    if (paused.length) {
      await this.pool.query(`update public.platform_incidents set lots_paused = lots_paused + $2 where id = $1`, [incident.id, paused.length])
    }
    return paused
  }

  private async resumeWatchdogLots(): Promise<string[]> {
    const { rows } = await this.pool.query<{ lot_id: string }>(
      `select lot_id::text from public.engine_lots
        where state->>'status' = 'paused' and state->>'pausedBy' = $1 order by lot_id`,
      [WATCHDOG_ACTOR_ID],
    )
    const resumed: string[] = []
    for (const { lot_id } of rows) {
      const r = await runLotCommand(this.pool, lot_id, { type: "resume", actorId: WATCHDOG_ACTOR_ID, reason: "Platform checks passed" })
      if (r.ok) resumed.push(lot_id)
    }
    return resumed
  }
}

export interface PlatformStatus {
  database: "up"
  workers: { nodeId: string; seenSecondsAgo: number; startedAt: string }[]
  relayBacklog: number
  relayLagMs: number
  incident: (Incident & { lotsPaused: number }) | null
}

/** Snapshot for health checks and the admin status page. Throws if the database is down. */
export async function platformStatus(pool: Pool): Promise<PlatformStatus> {
  const [workers, relay, incident] = await Promise.all([
    pool.query<{ node_id: string; ago: string; started_at: Date }>(
      `select node_id, extract(epoch from clock_timestamp() - seen_at)::float as ago, started_at
         from public.system_heartbeats where kind = 'worker' order by seen_at desc limit 20`,
    ),
    pool.query<{ backlog: string; lag_ms: string | null }>(
      `select count(*) as backlog, (extract(epoch from clock_timestamp() - min(created_at)) * 1000)::bigint as lag_ms
         from public.engine_outbox where published_at is null`,
    ),
    pool.query<{ id: string; reason: IncidentReason; started_ms: string; lots_paused: number }>(
      `select id::text, reason, (extract(epoch from started_at) * 1000)::bigint as started_ms, lots_paused
         from public.platform_incidents where resolved_at is null`,
    ),
  ])
  const i = incident.rows[0]
  return {
    database: "up",
    workers: workers.rows.map((w) => ({ nodeId: w.node_id, seenSecondsAgo: Math.round(Number(w.ago)), startedAt: w.started_at.toISOString() })),
    relayBacklog: Number(relay.rows[0].backlog),
    relayLagMs: relay.rows[0].lag_ms ? Number(relay.rows[0].lag_ms) : 0,
    incident: i ? { id: i.id, reason: i.reason, startedAt: Number(i.started_ms), lotsPaused: i.lots_paused } : null,
  }
}
