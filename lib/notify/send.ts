/**
 * Sends queued email. Only the log transport exists so far: the worker prints each message.
 * Add a real transport (SMTP or a provider API) behind EmailTransport before launch.
 *
 * In the worker, unsent rows are handed to the pg-boss "email-send" queue
 * (enqueuePendingEmails), which retries with backoff; deliverEmail sends one message.
 * sendPendingEmails is the older inline path, kept for tests and as a fallback.
 */
import type { Pool, PoolClient } from "pg"

export interface EmailTransport {
  send(message: { to: string; subject: string; text: string }): Promise<void>
}

export const logTransport: EmailTransport = {
  async send(m) {
    console.log(`\n--- email to ${m.to}: ${m.subject}\n${m.text}\n---`)
  },
}

/** Sends up to `batch` unsent messages; failed ones are retried on later ticks (max 5 attempts). */
export async function sendPendingEmails(pool: Pool, transport: EmailTransport, batch = 20): Promise<number> {
  const client = await pool.connect()
  let sent = 0
  try {
    await client.query("begin")
    const { rows } = await client.query<{ id: string; to_address: string; subject: string; body_text: string }>(
      `select id, to_address, subject, body_text from email_outbox
        where sent_at is null and queued_at is null and attempts < 5 order by id limit $1 for update skip locked`,
      [batch],
    )
    for (const row of rows) {
      try {
        await transport.send({ to: row.to_address, subject: row.subject, text: row.body_text })
        await client.query(`update email_outbox set sent_at = now(), attempts = attempts + 1 where id = $1`, [row.id])
        sent++
      } catch (error) {
        await client.query(`update email_outbox set attempts = attempts + 1, last_error = $2 where id = $1`, [
          row.id,
          String((error as Error).message ?? error).slice(0, 500),
        ])
      }
    }
    await client.query("commit")
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
  return sent
}

/** Hands unsent, unqueued messages to the job queue in one transaction. Returns how many. */
export async function enqueuePendingEmails(
  pool: Pool,
  enqueue: (client: PoolClient, emailIds: string[]) => Promise<void>,
  batch = 100,
): Promise<number> {
  const client = await pool.connect()
  try {
    await client.query("begin")
    const { rows } = await client.query<{ id: string }>(
      `select id::text from email_outbox where sent_at is null and queued_at is null order by id limit $1 for update skip locked`,
      [batch],
    )
    if (rows.length) {
      const ids = rows.map((r) => r.id)
      await enqueue(client, ids)
      await client.query(`update email_outbox set queued_at = now() where id = any($1::bigint[])`, [ids])
    }
    await client.query("commit")
    return rows.length
  } catch (error) {
    await client.query("rollback").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/**
 * Sends one queued message (a queue job). Already-sent messages are skipped, so a retry
 * after a crash doesn't send twice. Throws on failure so the queue retries it.
 */
export async function deliverEmail(pool: Pool, transport: EmailTransport, emailId: string): Promise<"sent" | "already_sent" | "missing"> {
  const { rows } = await pool.query<{ to_address: string; subject: string; body_text: string; sent_at: Date | null }>(
    `select to_address, subject, body_text, sent_at from email_outbox where id = $1`,
    [emailId],
  )
  const row = rows[0]
  if (!row) return "missing"
  if (row.sent_at) return "already_sent"
  try {
    await transport.send({ to: row.to_address, subject: row.subject, text: row.body_text })
  } catch (error) {
    await pool.query(`update email_outbox set attempts = attempts + 1, last_error = $2 where id = $1`, [
      emailId,
      String((error as Error).message ?? error).slice(0, 500),
    ])
    throw error
  }
  await pool.query(`update email_outbox set sent_at = now(), attempts = attempts + 1, last_error = null where id = $1 and sent_at is null`, [emailId])
  return "sent"
}
