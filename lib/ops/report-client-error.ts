/** Reports an error caught by an error boundary to Sentry, if browser Sentry is configured. */
export function reportClientError(error: unknown) {
  if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return
  import("@sentry/nextjs").then((Sentry) => Sentry.captureException(error)).catch(() => undefined)
}
