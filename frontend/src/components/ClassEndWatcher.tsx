import { useEffect, useRef } from "react"
import { useNavigate } from "@tanstack/react-router"
import { toast } from "sonner"
import { authClient, signOut } from "@/lib/auth"
import { apiFetch } from "@/lib/api"
import type { MeResponse } from "@/types"

const POLL_MS = 12_000

// Watches a student's class while they're signed in. When the class ends
// (session revoked or class expired), it signs them out and shows the
// "class ended" message above the login page.
export function ClassEndWatcher() {
  const navigate = useNavigate()
  const { data: session } = authClient.useSession()
  const isStudent = Boolean(session?.user?.isAnonymous)
  const wasActive = useRef(false)

  useEffect(() => {
    if (!isStudent) {
      wasActive.current = false
      return
    }
    let cancelled = false

    const check = async () => {
      try {
        const me = await apiFetch<MeResponse>("/me")
        if (cancelled) return
        if (me.user && me.activeClass) {
          wasActive.current = true
          return
        }
        // No active class (or signed out) — the class has ended/expired.
        wasActive.current = false
        await signOut().catch(() => {})
        await authClient.getSession({ query: { disableCookieCache: true } }).catch(() => {})
        toast.info("This class has ended")
        navigate({ to: "/login", search: { ended: true } })
      } catch {
        /* transient network error — try again next tick */
      }
    }

    const id = setInterval(check, POLL_MS)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [isStudent, navigate])

  return null
}
