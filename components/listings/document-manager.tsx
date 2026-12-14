"use client"

import { useRouter } from "next/navigation"
import { useRef, useState } from "react"
import { FileText, Upload } from "lucide-react"
import { selectClass } from "@/components/forms"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? ""
const KIND: Record<string, string> = { vet_report: "Vet report", xray: "X-rays", other: "Other" }

export function DocumentManager({ horseId, documents }: { horseId: string; documents: Array<{ id: string; title: string; kind: string }> }) {
  const router = useRouter()
  const file = useRef<HTMLInputElement>(null)
  const [kind, setKind] = useState("vet_report")
  const [title, setTitle] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function upload() {
    const f = file.current?.files?.[0]
    if (!f) return setError("Choose a file first")
    setBusy(true)
    setError(null)
    const body = new FormData()
    body.set("file", f)
    body.set("kind", kind)
    body.set("title", title || KIND[kind])
    const res = await fetch(`${BASE}/api/listings/${horseId}/documents`, { method: "POST", body }).catch(() => null)
    setBusy(false)
    if (!res?.ok) return setError(res ? ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Upload failed" : "Network error")
    setTitle("")
    if (file.current) file.current.value = ""
    router.refresh()
  }

  return (
    <div className="space-y-4">
      {documents.length > 0 && (
        <ul className="divide-y rounded-md border">
          {documents.map((d) => (
            <li key={d.id} className="flex items-center gap-2 p-3 text-sm">
              <FileText className="h-4 w-4 text-muted-foreground" />
              <a href={`${BASE}/api/documents/${d.id}`} target="_blank" rel="noreferrer" className="hover:underline">{d.title}</a>
              <span className="text-muted-foreground">· {KIND[d.kind]}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-2 sm:grid-cols-[160px_1fr]">
        <select className={selectClass} value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Document type">
          <option value="vet_report">Vet report</option>
          <option value="xray">X-rays</option>
          <option value="other">Other</option>
        </select>
        <Input placeholder="Title, e.g. Pre-sale vet check, Nov 2026" value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input ref={file} type="file" accept="application/pdf,image/jpeg,image/png" className="text-sm" />
        <Button type="button" variant="outline" onClick={upload} disabled={busy}>
          <Upload className="mr-2 h-4 w-4" /> {busy ? "Uploading…" : "Upload"}
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <p className="text-xs text-muted-foreground">Only bidders approved for the sale can open these, and every view is recorded.</p>
    </div>
  )
}
