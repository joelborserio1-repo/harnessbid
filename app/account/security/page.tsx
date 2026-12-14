import { AuthShell } from "@/components/auth/auth-shell"
import { TwoFactorSetup } from "@/components/auth/two-factor-setup"
import { requireUser } from "@/lib/auth/server"

export const metadata = { title: "Security | HarnessBid" }

export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ welcome?: string; next?: string; required?: string }> }) {
  const user = await requireUser("/account/security")
  const { welcome, next, required } = await searchParams
  const description = welcome
    ? `Welcome, ${user.name.split(" ")[0]}. One more step: protect your account with an authenticator app. It takes about a minute.`
    : required
      ? "Admin pages need two-factor turned on."
      : "Two-factor authentication protects your bids and payouts."
  return (
    <AuthShell eyebrow="Account security" title={user.twoFactorEnabled ? "Two-factor authentication" : "Set up two-factor"} description={description}>
      <TwoFactorSetup enabled={user.twoFactorEnabled} next={next} />
    </AuthShell>
  )
}
