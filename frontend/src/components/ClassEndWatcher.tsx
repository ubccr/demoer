import { useEffect } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { toast } from "sonner"
import { authClient, isStudent, signOut } from "@/lib/auth"
import { apiFetch } from "@/lib/api"
import type { MeResponse } from "@/types"

const POLL_MS = 12_000

/** Signs a student out when their class ends or expires. */
export function ClassEndWatcher() {
  const navigate = useNavigate()
  const { data: session } = authClient.useSession()
  const { data: me } = useQuery({
    queryKey: ["me", session?.user?.id],
    queryFn: () => apiFetch<MeResponse>("/me"),
    enabled: isStudent(session?.user),
    refetchInterval: POLL_MS,
  })
  const ended = me !== undefined && !(me.user && me.activeClass)

  useEffect(() => {
    if (!ended) return
    void (async () => {
      await signOut().catch(() => {})
      await authClient.getSession({ query: { disableCookieCache: true } }).catch(() => {})
      toast.info("This class has ended")
      navigate({ to: "/login", search: { ended: true } })
    })()
  }, [ended, navigate])

  return null
}
