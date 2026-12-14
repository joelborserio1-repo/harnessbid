/**
 * Event-log audit. For each closed lot it checks that:
 *   1. the hash chain is intact and ends at the hash stored on the lot;
 *   2. the engine, replaying the log from the lot's initial state, would have made
 *      every recorded decision (verifyLog);
 *   3. rebuilding the lot from its log gives exactly the stored result.
 * Results go to lot_audits. Incremental by default: a lot is re-audited only when its
 * log has grown since the last audit. `all: true` re-audits every closed lot.
 */
import type { Pool } from "pg"
import { canonicalJson } from "../auction/canonical"
import { replay, verifyLog } from "../auction/engine"
import { verifyChain } from "../auction/hash"
import { readLotEvents } from "../auction/store"
import type { LotState } from "../auction/types"

export interface AuditFailure {
  lotId: string
  problems: string[]
}

export interface AuditResult {
  audited: number
  failed: AuditFailure[]
}

/** Lots stored before `pausedBy` existed have no such key; treat it as null. */
const normalise = (s: LotState) => canonicalJson({ ...s, pausedBy: s.pausedBy ?? null })

export async function auditLot(pool: Pool, lotId: string): Promise<{ lastSeq: number; problems: string[] }> {
  const { rows } = await pool.query<{ state: LotState; initial_state: LotState | null; last_hash: string; last_seq: string }>(
    `select state, initial_state, last_hash, last_seq from public.engine_lots where lot_id = $1`,
    [lotId],
  )
  if (!rows.length) return { lastSeq: 0, problems: ["lot not found"] }
  const lot = rows[0]
  const log = await readLotEvents(pool, lotId)
  const problems: string[] = []

  const broken = verifyChain(lotId, log)
  if (broken !== null) problems.push(`hash chain broken at seq ${broken}`)
  const tip = log.length ? log[log.length - 1].hash : "0".repeat(64)
  if (tip !== lot.last_hash) problems.push("stored hash does not match the end of the chain")
  if (log.length !== Number(lot.last_seq)) problems.push(`log has ${log.length} events but the lot records ${lot.last_seq}`)

  if (!lot.initial_state) {
    problems.push("no initial state recorded (lot predates the audit), so the decisions can't be re-checked")
  } else {
    const events = log.map((r) => r.event)
    problems.push(...verifyLog(lot.initial_state, events))
    if (!problems.length) {
      try {
        if (normalise(replay(lot.initial_state, events)) !== normalise(lot.state)) {
          problems.push("rebuilding the lot from its log does not give the stored result")
        }
      } catch (error) {
        problems.push(`replay failed: ${(error as Error).message}`)
      }
    }
  }
  return { lastSeq: Number(lot.last_seq), problems }
}

export async function auditLots(pool: Pool, opts: { all?: boolean; limit?: number } = {}): Promise<AuditResult> {
  const { rows } = await pool.query<{ lot_id: string }>(
    `select l.lot_id::text
       from public.engine_lots l
       left join public.lot_audits a on a.lot_id = l.lot_id
      where l.state->>'status' in ('closed', 'withdrawn')
        and ($1::boolean or a.lot_id is null or a.last_seq < l.last_seq)
      order by l.updated_at
      limit $2`,
    [opts.all ?? false, opts.limit ?? 500],
  )
  const result: AuditResult = { audited: 0, failed: [] }
  for (const { lot_id } of rows) {
    const { lastSeq, problems } = await auditLot(pool, lot_id)
    await pool.query(
      `insert into public.lot_audits (lot_id, last_seq, ok, problems) values ($1, $2, $3, $4)
       on conflict (lot_id) do update set audited_at = now(), last_seq = excluded.last_seq, ok = excluded.ok, problems = excluded.problems`,
      [lot_id, lastSeq, problems.length === 0, JSON.stringify(problems)],
    )
    result.audited += 1
    if (problems.length) result.failed.push({ lotId: lot_id, problems })
  }
  return result
}
