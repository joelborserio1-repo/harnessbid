import { redirect } from "next/navigation"
import { AuthShell } from "@/components/auth/auth-shell"
import { LoginForm } from "@/components/auth/login-form"
import { currentUser } from "@/lib/auth/server"

export const metadata = { title: "Sign in | HarnessBid" }

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams
  if (await currentUser()) redirect(next && next.startsWith("/") && !next.startsWith("//") ? next : "/account")
  return (
    <AuthShell eyebrow="Account access" title="Sign in to HarnessBid" description="Bid, watch horses and manage your sales.">
      <LoginForm next={next} />
    </AuthShell>
  )
}
