/**
 * Outgoing email is queued in Postgres (email_outbox) inside the same transaction
 * as the change that caused it, and sent by the worker. In development the worker
 * prints messages and they are listed at /dev/mail.
 */
import type { Pool, PoolClient } from "pg"

export interface EmailMessage {
  to: string
  subject: string
  text: string
}

export async function queueEmail(db: Pool | PoolClient, message: EmailMessage): Promise<void> {
  await db.query(`insert into email_outbox (to_address, subject, body_text) values ($1, $2, $3)`, [
    message.to,
    message.subject,
    message.text,
  ])
}
