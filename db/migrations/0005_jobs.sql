-- Email delivery moves to the pg-boss job queue. email_outbox stays the record of what to
-- send; queued_at marks rows handed to the queue (in the same transaction as the job).
alter table email_outbox add column queued_at timestamptz;
create index email_outbox_unqueued_idx on email_outbox (id) where sent_at is null and queued_at is null;
