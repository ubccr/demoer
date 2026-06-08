import { authClient } from "@/lib/auth"
import { Button } from "@/components/ui/button"
import { UserCogIcon } from "lucide-react"

// Shown while an admin is impersonating another user. better-auth marks the
// session with `impersonatedBy`.
export function ImpersonationBanner() {
  const { data } = authClient.useSession()
  const impersonating = Boolean(data?.session?.impersonatedBy)
  if (!impersonating) return null

  const stop = async () => {
    await authClient.admin.stopImpersonating().catch(() => {})
    await authClient.getSession({ query: { disableCookieCache: true } }).catch(() => {})
    window.location.href = "/admin"
  }

  return (
    <div className="flex items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/15 px-4 py-1.5 text-sm">
      <span className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
        <UserCogIcon className="size-4" />
        Impersonating <span className="font-medium">{data?.user?.name}</span>
      </span>
      <Button variant="outline" size="xs" onClick={stop}>
        Stop impersonating
      </Button>
    </div>
  )
}
