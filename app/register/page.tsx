import { redirect } from "next/navigation"
import { AuthShell } from "@/components/auth/auth-shell"
import { RegisterForm } from "@/components/auth/register-form"
import { currentUser } from "@/lib/auth/server"

export const metadata = { title: "Create an account | HarnessBid" }

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams
  if (await currentUser()) redirect("/account")
  return (
    <AuthShell
      eyebrow="Join HarnessBid"
      title="Create your account"
      description="One account to buy and sell standardbreds. You'll set up an authenticator app next, then register for the sales you want to bid in."
    >
      <RegisterForm next={next} />
    </AuthShell>
  )
}
