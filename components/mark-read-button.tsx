"use client"

import { useTransition } from "react"
import { useRouter } from "next/navigation"
import { markReadAction } from "@/app/actions/notifications"
import { Button } from "@/components/ui/button"

export function MarkReadButton({ upTo }: { upTo: string }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          await markReadAction(upTo)
          router.refresh()
          window.dispatchEvent(new Event("harnessbid:notifications"))
        })
      }
    >
      Mark all read
    </Button>
  )
}
