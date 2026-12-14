"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import { authClient } from "@/lib/auth/client"
import { FormError } from "./auth-shell"

function safeNext(next: string | undefined) {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/account"
}

export function LoginForm({ next }: { next?: string }) {
  const router = useRouter()
  const [step, setStep] = useState<"password" | "code">("password")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [code, setCode] = useState("")
  const [useBackup, setUseBackup] = useState(false)
  const [trustDevice, setTrustDevice] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  function done() {
    router.push(safeNext(next))
    router.refresh()
  }

  async function submitPassword(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { data, error } = await authClient.signIn.email({ email, password })
    setBusy(false)
    if (error) return setError(error.status === 429 ? "Too many attempts. Wait a minute and try again." : "That email and password don't match an account.")
    if (data && "twoFactorRedirect" in data && data.twoFactorRedirect) return setStep("code")
    done()
  }

  async function submitCode(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const clean = code.replace(/\s/g, "")
    const { error } = useBackup
      ? await authClient.twoFactor.verifyBackupCode({ code: clean, trustDevice })
      : await authClient.twoFactor.verifyTotp({ code: clean, trustDevice })
    setBusy(false)
    if (error) return setError(useBackup ? "That backup code isn't valid or was already used." : "That code isn't right. Check the time on your phone and try the newest code.")
    done()
  }

  if (step === "code") {
    return (
      <form onSubmit={submitCode} className="space-y-4">
        <div>
          <h2 className="font-sora text-xl font-semibold">{useBackup ? "Enter a backup code" : "Enter your 6-digit code"}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {useBackup ? "Use one of the backup codes you saved when you set up two-factor." : "Open your authenticator app and enter the code for HarnessBid."}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="code">{useBackup ? "Backup code" : "Code"}</Label>
          <Input
            id="code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode={useBackup ? "text" : "numeric"}
            autoComplete="one-time-code"
            autoFocus
            required
            className="text-lg tracking-widest"
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Checkbox checked={trustDevice} onCheckedChange={(v) => setTrustDevice(v === true)} />
          Don&apos;t ask again on this device for 30 days
        </label>
        <FormError message={error} />
        <Button type="submit" disabled={busy} className="w-full bg-accent text-accent-foreground hover:bg-accent/90">
          {busy ? "Checking…" : "Verify and sign in"}
        </Button>
        <button type="button" className="w-full text-center text-sm text-primary hover:underline" onClick={() => { setUseBackup(!useBackup); setCode(""); setError(null) }}>
          {useBackup ? "Use my authenticator app instead" : "Lost your phone? Use a backup code"}
        </button>
      </form>
    )
  }

  return (
    <form onSubmit={submitPassword} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </div>
      <FormError message={error} />
      <Button type="submit" disabled={busy} className="w-full bg-accent text-accent-foreground hover:bg-accent/90">
        {busy ? "Signing in…" : "Sign in"}
      </Button>
      <p className="text-center text-sm text-muted-foreground">
        New to HarnessBid?{" "}
        <Link className="font-medium text-primary hover:underline" href={`/register${next ? `?next=${encodeURIComponent(next)}` : ""}`}>
          Create an account
        </Link>
      </p>
    </form>
  )
}
