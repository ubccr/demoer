import { useState } from "react"
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { toast } from "sonner"
import { apiFetch } from "@/lib/api"
import { authClient } from "@/lib/auth"
import type { JoinResponse } from "@/types"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp"
import { TicketIcon } from "lucide-react"

const CODE_LENGTH = 6

export const Route = createFileRoute("/join")({
  component: JoinPage,
})

function JoinPage() {
  const navigate = useNavigate()
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)

  const submit = async (e?: React.FormEvent, codeOverride?: string) => {
    e?.preventDefault()
    const value = (codeOverride ?? code).trim().toUpperCase()
    if (value.length < CODE_LENGTH) return
    setBusy(true)
    try {
      const res = await apiFetch<JoinResponse>("/classes/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: value }),
      })
      // Refresh the auth client's session cache, then enter the app.
      await authClient.getSession({ query: { disableCookieCache: true } })
      toast.success(res.resumed ? `Welcome back, ${res.displayName}` : `Joined ${res.className} as ${res.displayName}`)
      navigate({ to: "/" })
    } catch (err) {
      const msg = err instanceof Error && /4\d\d/.test(err.message) ? "Invalid or expired invite code" : "Could not join class"
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <TicketIcon className="size-5" /> Join a class
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={submit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="code">Invite code</Label>
                <InputOTP
                  id="code"
                  maxLength={CODE_LENGTH}
                  value={code}
                  onChange={(v: string) => {
                    const next = v.toUpperCase()
                    setCode(next)
                    if (next.length === CODE_LENGTH) submit(undefined, next)
                  }}
                  autoFocus
                  containerClassName="justify-center"
                >
                  <InputOTPGroup>
                    {Array.from({ length: CODE_LENGTH }).map((_, i) => (
                      <InputOTPSlot key={i} index={i} className="size-11 text-lg font-mono uppercase" />
                    ))}
                  </InputOTPGroup>
                </InputOTP>
                <p className="text-center text-xs text-muted-foreground">Ask your teacher for the code shown on their screen.</p>
              </div>
              <Button type="submit" className="w-full" disabled={busy || code.length < CODE_LENGTH}>
                {busy ? "Joining…" : "Join class"}
              </Button>
            </form>
          </CardContent>
        </Card>

        <p className="text-center text-sm text-muted-foreground">
          Teacher?{" "}
          <Link to="/login" className="underline hover:text-foreground">
            Sign in here
          </Link>
        </p>
      </div>
    </div>
  )
}
