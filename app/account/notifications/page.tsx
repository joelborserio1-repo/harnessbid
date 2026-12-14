import Link from "next/link"
import { Bell } from "lucide-react"
import { MarkReadButton } from "@/components/mark-read-button"
import { NotificationPreferences } from "@/components/notification-preferences"
import { PageFrame, PageHero } from "@/components/static-pages"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { requireUser } from "@/lib/auth/server"
import { getPool } from "@/lib/db/pool"
import { getPreferences, listNotifications } from "@/lib/notify/inbox"

export const metadata = { title: "Notifications | HarnessBid" }
export const dynamic = "force-dynamic"

const when = (d: Date) =>
  new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(d)

export default async function NotificationsPage() {
  const user = await requireUser("/account/notifications")
  const [items, prefs] = await Promise.all([listNotifications(getPool(), user.id), getPreferences(getPool(), user.id)])
  const unread = items.filter((i) => !i.read).length

  return (
    <PageFrame>
      <PageHero eyebrow="Your account" title="Notifications" description="Outbid alerts, lots you watch, and auction results." />
      <section className="mx-auto grid max-w-6xl gap-6 px-4 py-10 sm:px-6 lg:grid-cols-3 lg:px-8">
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
            <CardTitle className="flex items-center gap-2 font-sora text-lg">
              <Bell className="h-5 w-5 text-accent" /> {unread ? `${unread} unread` : "All caught up"}
            </CardTitle>
            {unread > 0 && (
              <MarkReadButton upTo={items[0].id} />
            )}
          </CardHeader>
          <CardContent>
            {items.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nothing yet. <Link href="/auctions" className="underline">Watch a lot</Link> or place a bid and alerts will appear here.
              </p>
            ) : (
              <ul className="divide-y">
                {items.map((n) => (
                  <li key={n.id} className="flex gap-3 py-3">
                    <span aria-hidden className={`mt-2 h-2 w-2 shrink-0 rounded-full ${n.read ? "bg-transparent" : "bg-accent"}`} />
                    <div className="min-w-0 flex-1">
                      <p className={`text-sm ${n.read ? "" : "font-semibold"}`}>
                        {n.link ? <Link href={n.link} className="hover:underline">{n.title}</Link> : n.title}
                        {!n.read && <span className="sr-only"> (unread)</span>}
                      </p>
                      <p className="text-sm text-muted-foreground">{n.body}</p>
                      <p className="mt-1 text-xs text-muted-foreground">{when(n.createdAt)}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card className="h-fit">
          <CardHeader>
            <CardTitle className="font-sora text-lg">How we contact you</CardTitle>
          </CardHeader>
          <CardContent>
            <NotificationPreferences email={prefs.email} />
          </CardContent>
        </Card>
      </section>
    </PageFrame>
  )
}
