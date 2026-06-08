import { createAuthClient } from "better-auth/react"
import { anonymousClient, adminClient } from "better-auth/client/plugins"
import { ac, roles } from "./permissions"
import { clearStoredActiveSession } from "./session-context"

// better-auth is mounted at /api/auth on the backend; Vite proxies /api through.
export const authClient = createAuthClient({
  baseURL: typeof window !== "undefined" ? window.location.origin : undefined,
  fetchOptions: { credentials: "include" },
  plugins: [anonymousClient(), adminClient({ ac, roles })],
})

export type AppRole = keyof typeof roles

// Wrap signOut so every sign-out path (logout button, class-end watcher)
// also drops the persisted active tutorial session.
const baseSignOut = authClient.signOut
export const signOut: typeof baseSignOut = (...args) => {
  clearStoredActiveSession()
  return baseSignOut(...args)
}

// Fully-inferred session types (include plugin fields: role, isAnonymous,
// banned, impersonatedBy, …). No manual interfaces or casts needed.
export type SessionData = typeof authClient.$Infer.Session
export type SessionUser = SessionData["user"]

type MaybeUser = Pick<SessionUser, "role" | "isAnonymous"> | null | undefined

export function canTeach(user: MaybeUser): boolean {
  return user?.role === "admin" || user?.role === "teacher"
}

export function isAdmin(user: MaybeUser): boolean {
  return user?.role === "admin"
}

export function isStudent(user: MaybeUser): boolean {
  return user?.role === "student" || user?.isAnonymous === true
}

export function roleLabel(user: MaybeUser): string {
  if (user?.role === "admin") return "Admin"
  if (user?.role === "teacher") return "Teacher"
  if (isStudent(user)) return "Student"
  return "User"
}

// For route guards (beforeLoad): resolve the current session once.
export async function fetchSession(): Promise<SessionData | null> {
  const { data } = await authClient.getSession()
  return data
}
