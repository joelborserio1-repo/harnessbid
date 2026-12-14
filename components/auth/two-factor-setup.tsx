"use client"

import QRCode from "qrcode"
import { useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import { CheckCircle2, ShieldCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { authClient } from "@/lib/auth/client"
import { FormError } from "./auth-shell"

type Stage = { kind: "start" } | { kind: "scan"; uri: string; secret: string; backupCodes: string[]; qr: string } | { kind: "done"; backupCodes: string[] }

export function TwoFactorSetup({ enabled, next }: { enabled: boolean; next?: string }) {
  const router = useRouter()
  const [stage, setStage] = useState<Stage>({ kind: "start" })
  const [password, setPassword] = useState("")
  const [code, setCode] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => setError(null), [stage.kind])

  async function begin(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    const { data, error } = await authClient.twoFactor.enable({ password, issuer: "HarnessBid" })
    setBusy(false)
    if (error || !data || !("totpURI" in data)) return setError(error?.status === 400 || error?.status === 401 ? "That password isn't right." : error?.message ?? "Couldn't start setup.")
    const secret = new URL(data.totpURI).searchParams.get("secret") ?? ""
    const qr = await QRCode.toDataURL(data.totpURI, { margin: 1, width: 220 })
    setStage({ kind: "scan", uri: data.totpURI, secret, backupCodes: data.backupCodes, qr })
  }

  async function confirm(e: React.FormEvent) {
    e.preventDefault()
    if (stage.kind !== "scan") return
    setBusy(true)
    const { error } = await authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, "") })
    setBusy(false)
    if (error) return setError("That code isn't right. Enter the newest 6-digit code from the app.")
    setStage({ kind: "done", backupCodes: stage.backupCodes })
    router.refresh()
  }

  async function disable() {
    const pw = window.prompt("Enter your password to turn off two-factor. You won't be able to bid until it's back on.")
    if (!pw) return
    const { error } = await authClient.twoFactor.disable({ password: pw })
    if (error) return setError("Couldn't turn off two-factor: check your password.")
    router.refresh()
  }

  if (stage.kind === "done") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 text-green-700">
          <CheckCircle2 className="h-5 w-5" />
          <p className="font-semibold">Two-factor is on. You can now register to bid.</p>
        </div>
        <BackupCodes codes={stage.backupCodes} />
        <Button onClick={() => router.push(next && next.startsWith("/") ? next : "/account")} className="w-full bg-accent text-accent-foreground hover:bg-accent/90">
          I&apos;ve saved my backup codes
        </Button>
      </div>
    )
  }

  if (enabled && stage.kind === "start") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 text-green-700">
          <ShieldCheck className="h-5 w-5" />
          <p className="font-semibold">Two-factor is on for this account.</p>
        </div>
        <p className="text-sm text-muted-foreground">You&apos;ll be asked for a code from your authenticator app when you sign in on a new device.</p>
        <FormError message={error} />
        <Button variant="outline" onClick={disable}>Turn off two-factor</Button>
      </div>
    )
  }

  if (stage.kind === "scan") {
    return (
      <form onSubmit={confirm} className="space-y-5">
        <ol className="list-decimal space-y-2 pl-5 text-sm">
          <li>Open an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy).</li>
          <li>Scan this code, or enter the key by hand.</li>
          <li>Type the 6-digit code it shows.</li>
        </ol>
        <div className="flex flex-col items-center gap-3 rounded-lg border bg-white p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={stage.qr} alt="QR code for your authenticator app" width={220} height={220} />
          <code className="break-all text-center text-xs text-muted-foreground">{stage.secret.match(/.{1,4}/g)?.join(" ")}</code>
        </div>
        <div className="space-y-2">
          <Label htmlFor="totp">6-digit code</Label>
          <Input id="totp" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" required className="text-lg tracking-widest" />
        </div>
        <FormError message={error} />
        <Button type="submit" disabled={busy} className="w-full bg-accent text-accent-foreground hover:bg-accent/90">
          {busy ? "Checking…" : "Turn on two-factor"}
        </Button>
      </form>
    )
  }

  return (
    <form onSubmit={begin} className="space-y-4">
      <p className="text-sm text-muted-foreground">
        HarnessBid needs an authenticator app on your phone before you can bid. It means nobody can bid as you, even if they learn your password.
      </p>
      <div className="space-y-2">
        <Label htmlFor="pw">Confirm your password</Label>
        <Input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </div>
      <FormError message={error} />
      <Button type="submit" disabled={busy} className="w-full bg-accent text-accent-foreground hover:bg-accent/90">
        {busy ? "Starting…" : "Set up authenticator app"}
      </Button>
    </form>
  )
}

function BackupCodes({ codes }: { codes: string[] }) {
  return (
    <div className="rounded-lg border bg-secondary/40 p-4">
      <p className="text-sm font-semibold">Backup codes</p>
      <p className="mt-1 text-xs text-muted-foreground">Each works once if you lose your phone. Store them somewhere safe; they won&apos;t be shown again.</p>
      <ul className="mt-3 grid grid-cols-2 gap-2 font-mono text-sm">
        {codes.map((c) => (
          <li key={c} className="rounded bg-background px-2 py-1 text-center">{c}</li>
        ))}
      </ul>
      <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => navigator.clipboard?.writeText(codes.join("\n"))}>
        Copy codes
      </Button>
    </div>
  )
}
