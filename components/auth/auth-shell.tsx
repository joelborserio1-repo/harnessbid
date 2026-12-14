import { BadgeCheck } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { PageFrame } from "@/components/static-pages"

const POINTS: Array<[string, string]> = [
  ["Fair, recorded bidding", "Every bid is decided by one server and kept in a log that can't be edited."],
  ["Protected accounts", "An authenticator app is required before you bid, so nobody else can bid as you."],
  ["Watch and get alerts", "Save horses and get told when you're outbid or a lot is about to close."],
]

export function AuthShell({ eyebrow, title, description, children }: { eyebrow: string; title: string; description: string; children: React.ReactNode }) {
  return (
    <PageFrame>
      <section className="bg-primary py-10 sm:py-12">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <p className="text-sm font-semibold uppercase tracking-wider text-accent">{eyebrow}</p>
          <h1 className="mt-3 font-sora text-3xl font-semibold tracking-wide text-primary-foreground sm:text-4xl">{title}</h1>
          <p className="mt-4 max-w-2xl text-primary-foreground/75">{description}</p>
        </div>
      </section>
      <section className="mx-auto grid max-w-6xl gap-8 px-4 py-10 sm:px-6 lg:grid-cols-[1fr_440px] lg:px-8 lg:py-14">
        <div className="order-2 grid gap-4 sm:grid-cols-3 lg:order-1 lg:grid-cols-1">
          {POINTS.map(([t, b]) => (
            <Card key={t} className="border-border/70 bg-card">
              <CardContent className="p-5">
                <BadgeCheck className="mb-3 h-5 w-5 text-accent" />
                <h2 className="font-sora text-lg font-semibold">{t}</h2>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">{b}</p>
              </CardContent>
            </Card>
          ))}
        </div>
        <Card className="order-1 border-border/70 bg-card lg:order-2">
          <CardContent className="p-6 sm:p-8">{children}</CardContent>
        </Card>
      </section>
    </PageFrame>
  )
}

export function FormError({ message }: { message: string | null | undefined }) {
  if (!message) return null
  return (
    <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {message}
    </p>
  )
}
