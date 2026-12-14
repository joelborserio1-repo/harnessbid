"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { authClient } from "@/lib/auth/client"
import { FormError } from "./auth-shell"

export function RegisterForm({ next }: { next?: string }) {
  const router = useRouter()
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (password.length < 10) return setError("Use at least 10 characters for your password.")
    setBusy(true)
    setError(null)
    const { error } = await authClient.signUp.email({ name: name.trim(), email: email.trim(), password })
    setBusy(false)
    if (error) {
      return setError(
        error.code === "USER_ALREADY_EXISTS" || error.status === 422
          ? "There's already an account with that email. Sign in instead."
          : error.message ?? "Couldn't create the account. Try again.",
      )
    }
    const after = next && next.startsWith("/") && !next.startsWith("//") ? next : "/account"
    router.push(`/account/security?welcome=1&next=${encodeURIComponent(after)}`)
    router.refresh()
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="name">Full name</Label>
        <Input id="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} />
        <p className="text-xs text-muted-foreground">Use your legal name; it must match your ID when you register to bid.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <Input id="password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} />
        <p className="text-xs text-muted-foreground">At least 10 characters.</p>
      </div>
      <FormError message={error} />
      <Button type="submit" disabled={busy} className="w-full bg-accent text-accent-foreground hover:bg-accent/90">
        {busy ? "Creating account…" : "Create account"}
      </Button>
      <p className="text-center text-xs text-muted-foreground">
        By creating an account you agree to the <Link href="/terms" className="underline">terms</Link> and{" "}
        <Link href="/privacy" className="underline">privacy policy</Link>.
      </p>
      <p className="text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link className="font-medium text-primary hover:underline" href="/login">
          Sign in
        </Link>
      </p>
    </form>
  )
}
