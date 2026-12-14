/**
 * Durable background jobs on pg-boss (open source, runs inside our own Postgres; no Redis).
 * Each job is retried with exponential backoff; one that keeps failing goes to a
 * dead-letter queue (and to the error log / Sentry) instead of blocking the jobs behind it.
 *
 * The auction engine itself does NOT run on the queue: opening, closing and the watchdog
 * stay on the worker's sub-second tick, which is checked under each lot's row lock.
 */
import { PgBoss } from "pg-boss"
import type { PoolClient } from "pg"

export const QUEUES = {
  lotEvent: "lot-event-notify",
  lotEventDead: "lot-event-notify-dead",
  email: "email-send",
  emailDead: "email-send-dead",
} as const

const DAY = 86_400

/** pg-boss jobs written through our own transaction, so they commit (or roll back) with it. */
export function txDb(client: PoolClient) {
  return { executeSql: (text: string, values?: unknown[]) => client.query(text, values as unknown[]) }
}

export async function startBoss(opts: { connectionString?: string; schema?: string; max?: number } = {}): Promise<PgBoss> {
  const connectionString = opts.connectionString ?? process.env.DATABASE_URL
  if (!connectionString) throw new Error("DATABASE_URL is not set")
  const boss = new PgBoss({
    connectionString,
    schema: opts.schema ?? process.env.PGBOSS_SCHEMA ?? "pgboss",
    max: opts.max ?? 4,
    application_name: "harnessbid-jobs",
  })
  await boss.start()
  await ensureQueues(boss)
  return boss
}

async function ensureQueue(boss: PgBoss, name: string, options: Parameters<PgBoss["createQueue"]>[1]) {
  if (!(await boss.getQueue(name))) await boss.createQueue(name, options)
}

export async function ensureQueues(boss: PgBoss) {
  // Dead letters are kept 30 days for investigation.
  await ensureQueue(boss, QUEUES.lotEventDead, { retentionSeconds: 30 * DAY, deleteAfterSeconds: 30 * DAY })
  await ensureQueue(boss, QUEUES.emailDead, { retentionSeconds: 30 * DAY, deleteAfterSeconds: 30 * DAY })
  // Alerts matter in minutes: retry quickly, give up after about an hour.
  await ensureQueue(boss, QUEUES.lotEvent, {
    retryLimit: 10,
    retryDelay: 2,
    retryBackoff: true,
    retryDelayMax: 600,
    expireInSeconds: 60,
    deadLetter: QUEUES.lotEventDead,
  })
  // Email providers have outages: back off up to an hour between tries, about a day in all.
  await ensureQueue(boss, QUEUES.email, {
    retryLimit: 12,
    retryDelay: 30,
    retryBackoff: true,
    retryDelayMax: 3_600,
    expireInSeconds: 120,
    deadLetter: QUEUES.emailDead,
  })
}

export type { PgBoss }
