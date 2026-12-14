"use client"

import { useEffect } from "react"
import { ErrorPageContent } from "@/components/static-pages"
import { reportClientError } from "@/lib/ops/report-client-error"

export default function Error({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => reportClientError(error), [error])
  return <ErrorPageContent />
}
