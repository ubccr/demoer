/** Like the other modules here, this imports nothing. Every account has exactly one of these roles; "student" is the anonymous account a class invite creates. */
export type Role = "admin" | "teacher" | "user" | "student"

type MaybeUser = { role?: string | null } | null | undefined

export function isAdmin(user: MaybeUser): boolean {
  return user?.role === "admin"
}

export function canTeach(user: MaybeUser): boolean {
  return user?.role === "admin" || user?.role === "teacher"
}

/** Only students are limited to their class's tutorials. */
export function isStudent(user: MaybeUser): boolean {
  return user?.role === "student"
}

/** A new registration is created banned with this reason until an admin enables it. It tells a pending account from one that was disabled later. */
export const PENDING_BAN_REASON = "Pending administrator approval"
