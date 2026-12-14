"use client"

import { useRouter } from "next/navigation"
import { useRef, useState } from "react"
import { Camera, Star, Trash2 } from "lucide-react"
import { photoAction } from "@/app/actions/listings"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? ""

export function PhotoManager({
  horseId,
  photos,
  editable,
  minPhotos,
}: {
  horseId: string
  photos: Array<{ id: string; key: string; isPrimary: boolean }>
  editable: boolean
  minPhotos: number
}) {
  const router = useRouter()
  const input = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [errors, setErrors] = useState<string[]>([])

  async function upload(files: FileList | null) {
    if (!files?.length) return
    const list = Array.from(files)
    setErrors([])
    setProgress({ done: 0, total: list.length })
    const failed: string[] = []
    for (const [i, file] of list.entries()) {
      const body = new FormData()
      body.set("file", file)
      const res = await fetch(`${BASE}/api/listings/${horseId}/photos`, { method: "POST", body }).catch(() => null)
      if (!res?.ok) {
        const msg = res ? ((await res.json().catch(() => ({}))) as { error?: string }).error : "Network error"
        failed.push(`${file.name}: ${msg ?? "upload failed"}`)
      }
      setProgress({ done: i + 1, total: list.length })
    }
    setErrors(failed)
    setProgress(null)
    if (input.current) input.current.value = ""
    router.refresh()
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {photos.map((p) => (
          <div key={p.id} className="group relative overflow-hidden rounded-lg border bg-muted">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`${BASE}/api/media/${p.key}`} alt="" className="aspect-[4/3] w-full object-cover" />
            {p.isPrimary && <span className="absolute left-2 top-2 rounded bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground">Main photo</span>}
            {editable && (
              <form action={photoAction} className="absolute bottom-2 right-2 flex gap-1">
                <input type="hidden" name="horseId" value={horseId} />
                <input type="hidden" name="photoId" value={p.id} />
                {!p.isPrimary && (
                  <Button size="icon" variant="secondary" name="op" value="primary" title="Make main photo" className="h-8 w-8">
                    <Star className="h-4 w-4" />
                  </Button>
                )}
                <Button size="icon" variant="secondary" name="op" value="remove" title="Remove photo" className="h-8 w-8">
                  <Trash2 className="h-4 w-4" />
                </Button>
              </form>
            )}
          </div>
        ))}
      </div>
      {editable && (
        <div className="space-y-2">
          <input ref={input} type="file" accept="image/*" multiple className="hidden" onChange={(e) => upload(e.target.files)} />
          <Button type="button" variant="outline" disabled={!!progress} onClick={() => input.current?.click()}>
            <Camera className="mr-2 h-4 w-4" /> {photos.length ? "Add more photos" : "Add photos"}
          </Button>
          <p className="text-xs text-muted-foreground">
            At least {minPhotos} clear photos: side on, front, and the horse moving if you can. Large photos are resized automatically and location data is removed.
          </p>
          {progress && (
            <div className="max-w-sm space-y-1">
              <Progress value={(progress.done / progress.total) * 100} />
              <p className="text-xs text-muted-foreground">Uploading {progress.done} of {progress.total}…</p>
            </div>
          )}
          {errors.length > 0 && (
            <ul className="space-y-1 text-sm text-destructive">
              {errors.map((e) => <li key={e}>{e}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
