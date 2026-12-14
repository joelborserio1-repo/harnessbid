/**
 * Sentry for the background worker. Does nothing unless SENTRY_DSN is set.
 * No personal data is sent: errors carry the step name and ids only.
 */
import { SENTRY_DATA_COLLECTION } from "./sentry-privacy"
import * as Sentry from "@sentry/node"
import { setErrorSink } from "./log"

export function initWorkerSentry(): boolean {
  const dsn = process.env.SENTRY_DSN
  if (!dsn) return false
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? "development",
    release: process.env.SENTRY_RELEASE,
    dataCollection: { ...SENTRY_DATA_COLLECTION, httpBodies: [...SENTRY_DATA_COLLECTION.httpBodies] },
    tracesSampleRate: 0,
    initialScope: { tags: { service: "harnessbid-worker" } },
  })
  setErrorSink((error, fields) => {
    Sentry.withScope((scope) => {
      for (const [k, v] of Object.entries(fields)) scope.setExtra(k, v)
      if (typeof fields.step === "string") scope.setTag("step", fields.step)
      Sentry.captureException(error)
    })
  })
  return true
}

export async function flushWorkerSentry() {
  await Sentry.flush(2_000).catch(() => undefined)
}
