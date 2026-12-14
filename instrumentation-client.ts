/**
 * Browser start-up hook. Sends browser errors to Sentry only when NEXT_PUBLIC_SENTRY_DSN is
 * set; otherwise the Sentry code is never downloaded.
 */
import { SENTRY_DATA_COLLECTION } from "./lib/ops/sentry-privacy"
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN

if (dsn) {
  import("@sentry/nextjs").then((Sentry) => {
    Sentry.init({
      dsn,
      environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,
      dataCollection: { ...SENTRY_DATA_COLLECTION, httpBodies: [...SENTRY_DATA_COLLECTION.httpBodies] },
      tracesSampleRate: 0,
    })
  })
}
