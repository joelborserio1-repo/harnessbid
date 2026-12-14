/** Queue producers and consumers for lot alerts and email (see boss.ts). */
import type { Pool, PoolClient } from "pg"
import { log } from "../ops/log"
import { notifyLotEvent } from "../notify/lot-notifier"
import { deliverEmail, type EmailTransport } from "../notify/send"
import { QUEUES, txDb, type PgBoss } from "./boss"

/** Writes one alert job per lot event inside the caller's transaction. */
export function lotEventEnqueuer(boss: PgBoss) {
  return async (client: PoolClient, globalIds: string[]) => {
    await boss.insert(QUEUES.lotEvent, globalIds.map((globalId) => ({ data: { globalId } })), { db: txDb(client) })
  }
}

/** Writes one email job per outbox row inside the caller's transaction. */
export function emailEnqueuer(boss: PgBoss) {
  return async (client: PoolClient, emailIds: string[]) => {
    await boss.insert(QUEUES.email, emailIds.map((emailId) => ({ data: { emailId } })), { db: txDb(client) })
  }
}

export async function startJobWorkers(boss: PgBoss, pool: Pool, transport: EmailTransport) {
  await boss.work<{ globalId: string }>(QUEUES.lotEvent, { batchSize: 1, localConcurrency: 4, pollingIntervalSeconds: 1 }, async ([job]) => {
    try {
      return { sent: await notifyLotEvent(pool, job.data.globalId) }
    } catch (error) {
      log.warn("lot alert job failed; will retry", { jobId: job.id, globalId: job.data.globalId, retry: job.retryCount, err: String(error) })
      throw error
    }
  })

  await boss.work<{ emailId: string }>(QUEUES.email, { batchSize: 1, localConcurrency: 2, pollingIntervalSeconds: 2 }, async ([job]) => {
    try {
      return { result: await deliverEmail(pool, transport, job.data.emailId) }
    } catch (error) {
      log.warn("email job failed; will retry", { jobId: job.id, emailId: job.data.emailId, retry: job.retryCount, err: String(error) })
      throw error
    }
  })

  // Dead letters: every retry failed. Record loudly (and to Sentry); the payload stays in
  // the dead-letter queue for 30 days so it can be replayed once the cause is fixed.
  for (const [dead, what] of [
    [QUEUES.lotEventDead, "lot alert"],
    [QUEUES.emailDead, "email"],
  ] as const) {
    await boss.work<Record<string, unknown>>(dead, { batchSize: 10, pollingIntervalSeconds: 30 }, async (jobs) => {
      for (const job of jobs) {
        log.error(`${what} job gave up after all retries`, { queue: dead, jobId: job.id, data: job.data, error: new Error(`${what} job dead-lettered`) })
      }
    })
  }
}
