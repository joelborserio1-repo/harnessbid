/**
 * Sends queued email. Only the log transport exists so far: the worker prints each message.
 * Add a real transport (SMTP or a provider API) behind EmailTransport before launch.
 */
import type { Pool } from "pg"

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
        where sent_at is null and attempts < 5 order by id limit $1 for update skip locked`,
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
