/**
 * Server start-up hooks (Next.js instrumentation). Both are off unless configured:
 *   OTEL_EXPORTER_OTLP_ENDPOINT  traces to any OpenTelemetry backend (Grafana Cloud, Honeycomb, ...)
 *   SENTRY_DSN                   server errors to Sentry
 */
import { SENTRY_DATA_COLLECTION } from "./lib/ops/sentry-privacy"
import type { Instrumentation } from "next"

const otelEnabled = () => Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT)

export async function register() {
  if (otelEnabled()) {
    const { registerOTel } = await import("@vercel/otel")
    registerOTel({ serviceName: process.env.OTEL_SERVICE_NAME ?? "harnessbid-web" })
  }
  if (process.env.SENTRY_DSN) {
    const Sentry = await import("@sentry/nextjs")
    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,
      release: process.env.SENTRY_RELEASE,
      dataCollection: { ...SENTRY_DATA_COLLECTION, httpBodies: [...SENTRY_DATA_COLLECTION.httpBodies] },
      tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0),
      // When traces go to an OpenTelemetry backend, @vercel/otel owns the tracer provider.
      enableOpenTelemetrySetup: !otelEnabled(),
    })
  }
}

export const onRequestError: Instrumentation.onRequestError = async (...args) => {
  if (!process.env.SENTRY_DSN) return
  const Sentry = await import("@sentry/nextjs")
  Sentry.captureRequestError(...args)
}
