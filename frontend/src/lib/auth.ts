import { createAuthClient } from "better-auth/react"
import { anonymousClient, adminClient } from "better-auth/client/plugins"
import { canTeach, isAdmin, isStudent } from "@shared/roles"
import { ac, roles } from "./permissions"
import { clearStoredActiveSession } from "./session-context"

export const authClient = createAuthClient({
  baseURL: typeof window !== "undefined" ? window.location.origin : undefined,
  fetchOptions: { credentials: "include" },
  plugins: [anonymousClient(), adminClient({ ac, roles })],
})

export type AppRole = keyof typeof roles

// Wrap signOut so every sign-out path (logout button, class-end watcher) also drops the persisted active tutorial session.
const baseSignOut = authClient.signOut
export const signOut: typeof baseSignOut = (...args) => {
  clearStoredActiveSession()
  return baseSignOut(...args)
}

export type SessionData = typeof authClient.$Infer.Session
export type SessionUser = SessionData["user"]

export { canTeach, isAdmin, isStudent }

type MaybeUser = Pick<SessionUser, "role"> | null | undefined

export function roleLabel(user: MaybeUser): string {
  if (user?.role === "admin") return "Admin"
  if (user?.role === "teacher") return "Teacher"
  if (isStudent(user)) return "Student"
  return "User"
}

export async function fetchSession(): Promise<SessionData | null> {
  const { data } = await authClient.getSession()
  return data
}
