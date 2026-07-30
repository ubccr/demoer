import { useEffect, useRef, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { toast } from "sonner"
import { ApiError, apiFetch } from "@/lib/api"
import { authClient } from "@/lib/auth"
import type { JoinResponse } from "@/types"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp"

export const CODE_LENGTH = 6

export function normalizeCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, CODE_LENGTH)
}

/**
 * The invite-code OTP entry + join flow used on the /login route.
 * Pass `initialCode` (e.g. from a one-click link) and `autoSubmit` to have a
 * complete code submitted automatically on mount.
 */
export function ClassCodeForm({
  initialCode,
  autoSubmit = false,
}: {
  initialCode?: string
  autoSubmit?: boolean
}) {
  const navigate = useNavigate()
  const [code, setCode] = useState(() => normalizeCode(initialCode ?? ""))
  const [busy, setBusy] = useState(false)
  const autoSubmitted = useRef(false)

  const submit = async (e?: React.FormEvent, codeOverride?: string) => {
    e?.preventDefault()
    const value = normalizeCode(codeOverride ?? code)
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
      navigate({ to: "/tutorials" })
    } catch (err) {
      // A closed roster, an ended class and a rate limit each have their own
      // message worth showing — falling back to "invalid code" would send a
      // student hunting for a typo that isn't there.
      let msg = "Could not join class"
      if (err instanceof ApiError) {
        if (err.status === 404) msg = "Invalid or expired invite code"
        else if (err.serverMessage) msg = err.serverMessage
        else if (err.status >= 400 && err.status < 500) msg = "Invalid or expired invite code"
      }
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }

  // If arriving via a one-click link with a full code, submit it automatically.
  useEffect(() => {
    if (!autoSubmit || autoSubmitted.current) return
    const prefilled = normalizeCode(initialCode ?? "")
    if (prefilled.length === CODE_LENGTH) {
      autoSubmitted.current = true
      submit(undefined, prefilled)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCode, autoSubmit])

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="code">Invite code</Label>
        <InputOTP
          id="code"
          maxLength={CODE_LENGTH}
          value={code}
          onChange={(v: string) => {
            const next = normalizeCode(v)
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
  )
}
