import { useCallback, useEffect, useState } from "react"
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router"
import { toast } from "sonner"
import { fetchSession, isAdmin, authClient } from "@/lib/auth"
import type { AppRole } from "@/lib/auth"
import type { AdminUser } from "@/types"
import { PENDING_BAN_REASON } from "@shared/roles"

// Roles an admin can assign from the UI ("student" is reserved for anonymous joins).
const ASSIGNABLE_ROLES = ["user", "teacher", "admin"] as const
type AssignableRole = (typeof ASSIGNABLE_ROLES)[number]

function isAssignableRole(value: string): value is AssignableRole {
  return (ASSIGNABLE_ROLES as readonly string[]).includes(value)
}
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { ConfirmDialog } from "@/components/ConfirmDialog"
import { ShieldIcon, UserCogIcon, Trash2Icon } from "lucide-react"

export const Route = createFileRoute("/admin")({
  beforeLoad: async () => {
    const session = await fetchSession()
    if (!session?.user) throw redirect({ to: "/login" })
    if (!isAdmin(session.user)) throw redirect({ to: "/" })
  },
  component: AdminPage,
})

// Registered accounts only (anonymous students are filtered out server-side).
async function loadUsers(): Promise<AdminUser[]> {
  const res = await authClient.admin.listUsers({
    query: {
      limit: 500,
      sortBy: "createdAt",
      sortDirection: "desc",
      filterField: "isAnonymous",
      filterOperator: "eq",
      filterValue: false,
    },
  })
  if (res.error) throw new Error(res.error.message)
  return (res.data?.users ?? []).map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role ?? null,
    banned: u.banned ?? null,
    banReason: u.banReason ?? null,
    createdAt: u.createdAt,
  }))
}

function AdminPage() {
  const navigate = useNavigate()
  const [users, setUsers] = useState<AdminUser[]>([])
  const [loading, setLoading] = useState(true)
  const { data: session } = authClient.useSession()
  const myId = session?.user?.id

  const refresh = useCallback(() => {
    loadUsers()
      .then(setUsers)
      .catch(() => toast.error("Failed to load users"))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  const setRole = async (id: string, role: AssignableRole) => {
    setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, role } : u)))
    const res = await authClient.admin.setRole({ userId: id, role: role satisfies AppRole })
    if (res.error) {
      toast.error(res.error.message || "Could not change role")
      refresh()
    } else {
      toast.success("Role updated")
    }
  }

  const setEnabled = async (id: string, enabled: boolean) => {
    setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, banned: !enabled, banReason: null } : u)))
    const res = enabled
      ? await authClient.admin.unbanUser({ userId: id })
      : await authClient.admin.banUser({ userId: id, banReason: "Disabled by an administrator" })
    if (res.error) {
      toast.error(res.error.message || "Could not update account")
      refresh()
    } else {
      toast.success(enabled ? "Account enabled" : "Account disabled")
    }
  }

  const removeUser = async (id: string, name: string) => {
    setUsers((prev) => prev.filter((u) => u.id !== id))
    const res = await authClient.admin.removeUser({ userId: id })
    if (res.error) {
      toast.error(res.error.message || "Could not delete user")
      refresh()
    } else {
      toast.success(`Deleted ${name}`)
    }
  }

  const impersonate = async (id: string) => {
    const res = await authClient.admin.impersonateUser({ userId: id })
    if (res.error) {
      toast.error(res.error.message || "Could not impersonate")
      return
    }
    await authClient.getSession({ query: { disableCookieCache: true } }).catch(() => {})
    navigate({ to: "/" })
  }

  return (
    <div className="h-full overflow-y-auto bg-background">
      <main className="mx-auto max-w-4xl px-6 py-8">
        <div className="mb-6">
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <ShieldIcon className="size-5" /> Users
          </h1>
          <p className="text-sm text-muted-foreground">
            Approve new accounts and assign roles. New registrations are disabled until enabled here.
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Registered accounts</CardTitle>
          </CardHeader>
          <CardContent>
            {loading ? (
              <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>User</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Enabled</TableHead>
                    <TableHead>Joined</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {users.map((u) => {
                    const isSelf = u.id === myId
                    return (
                      <TableRow key={u.id}>
                        <TableCell>
                          <div className="flex flex-col">
                            <span className="font-medium">
                              {u.name}
                              {isSelf && <Badge variant="secondary" className="ml-2">You</Badge>}
                              {u.banned && u.banReason === PENDING_BAN_REASON && (
                                <Badge variant="outline" className="ml-2">Awaiting approval</Badge>
                              )}
                            </span>
                            <span className="text-xs text-muted-foreground">{u.email}</span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <NativeSelect
                            size="sm"
                            value={u.role ?? "user"}
                            disabled={isSelf}
                            onChange={(e) => {
                              if (isAssignableRole(e.target.value)) setRole(u.id, e.target.value)
                            }}
                          >
                            <NativeSelectOption value="user">User</NativeSelectOption>
                            <NativeSelectOption value="teacher">Teacher</NativeSelectOption>
                            <NativeSelectOption value="admin">Admin</NativeSelectOption>
                          </NativeSelect>
                        </TableCell>
                        <TableCell>
                          <Switch
                            checked={!u.banned}
                            disabled={isSelf}
                            onCheckedChange={(checked: boolean) => setEnabled(u.id, checked)}
                          />
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {new Date(u.createdAt).toLocaleDateString()}
                        </TableCell>
                        <TableCell className="text-right">
                          {!isSelf && (
                            <div className="flex items-center justify-end gap-1">
                              {!u.banned && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => impersonate(u.id)}
                                  title="Impersonate"
                                >
                                  <UserCogIcon className="size-4" />
                                  Impersonate
                                </Button>
                              )}
                              <ConfirmDialog
                                trigger={
                                  <Button variant="ghost" size="icon" aria-label="Delete user" className="text-muted-foreground hover:text-destructive">
                                    <Trash2Icon className="size-4" />
                                  </Button>
                                }
                                title={`Delete ${u.name}?`}
                                description="This permanently deletes the account and any classes they own. This can't be undone."
                                confirmLabel="Delete user"
                                destructive
                                onConfirm={() => removeUser(u.id, u.name)}
                              />
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  )
}
