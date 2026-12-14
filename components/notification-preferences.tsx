"use client"

import { useActionState } from "react"
import { savePreferencesAction } from "@/app/actions/notifications"
import { ActionMessage } from "@/components/forms"
import { Button } from "@/components/ui/button"

export function NotificationPreferences({ email }: { email: boolean }) {
  const [state, action, pending] = useActionState(savePreferencesAction, undefined)
  return (
    <form action={action} className="space-y-4">
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" name="email" defaultChecked={email} className="mt-1 h-4 w-4 accent-[var(--accent)]" />
        <span>
          <span className="font-medium">Email me</span>
          <span className="block text-muted-foreground">Outbid, lot opening, closing soon, and results. Account and security emails are always sent.</span>
        </span>
      </label>
      <label className="flex items-start gap-3 text-sm text-muted-foreground">
        <input type="checkbox" disabled className="mt-1 h-4 w-4" />
        <span>
          <span className="font-medium">Text messages and phone alerts</span>
          <span className="block">Coming later.</span>
        </span>
      </label>
      <div className="flex items-center gap-3">
        <Button type="submit" variant="outline" disabled={pending}>Save</Button>
        <ActionMessage state={state} />
      </div>
    </form>
  )
}
