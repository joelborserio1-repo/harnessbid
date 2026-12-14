"use client"

/** Last-resort error page, used when the root layout itself fails. Kept dependency-free. */
import { useEffect } from "react"
import { reportClientError } from "@/lib/ops/report-client-error"

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => reportClientError(error), [error])
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", background: "#F2F2F2", color: "#141414", margin: 0 }}>
        <main style={{ maxWidth: 520, margin: "15vh auto", padding: 24 }}>
          <h1 style={{ color: "#00205E", fontSize: 28 }}>Something went wrong</h1>
          <p>We couldn&apos;t load this page. Bids you placed before this happened are safe.</p>
          <button
            onClick={reset}
            style={{ marginTop: 16, background: "#00205E", color: "#fff", border: 0, borderRadius: 8, padding: "10px 18px", cursor: "pointer" }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  )
}
