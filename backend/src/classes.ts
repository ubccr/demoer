import { and, count, desc, eq, gt, inArray, isNull, lte } from "drizzle-orm"
import { db, schema } from "./db/index.js"
import { auth } from "./auth.js"
import { generateInviteCode, generateStudentName } from "./usernames.js"
import { listTutorials } from "./tutorials/tutorials.js"
import { cleanupSessionsForClass } from "./sessions/sessions.js"
import { classLog as log } from "./debug.js"

const { classroom, enrollment, user, session, tutorialSession } = schema

// Defaults to 24 hours; 0 or blank means no cap.
const rawMaxDuration = process.env.CLASS_MAX_DURATION_MINUTES
const MAX_DURATION_MIN =
  rawMaxDuration === undefined || rawMaxDuration === "" ? 24 * 60 : Number(rawMaxDuration)

export type ClassRow = typeof classroom.$inferSelect

export interface CreateClassInput {
  teacherId: string
  name: string
  tutorialSlugs: string[]
  durationMinutes: number
}

export async function createClass(input: CreateClassInput) {
  // Published only: a class built from a draft would show its students an empty tutorial list.
  const valid = new Set(listTutorials({ includeDrafts: false }).map((t) => t.slug))
  const slugs = input.tutorialSlugs.filter((s) => valid.has(s))
  if (slugs.length === 0) throw new Error("no valid tutorials selected")

  const requested = Math.max(Math.round(input.durationMinutes), 1)
  const duration = MAX_DURATION_MIN > 0 ? Math.min(requested, MAX_DURATION_MIN) : requested
  const expiresAt = new Date(Date.now() + duration * 60_000)

  // The unique index on invite_code decides a collision: onConflictDoNothing returns no row, and the next attempt draws a new code.
  for (let attempt = 0; attempt < 5; attempt++) {
    const [row] = await db
      .insert(classroom)
      .values({
        name: input.name.trim() || "Untitled class",
        teacherId: input.teacherId,
        inviteCode: generateInviteCode(),
        tutorialSlugs: slugs,
        status: "active",
        expiresAt,
      })
      .onConflictDoNothing({ target: classroom.inviteCode })
      .returning()
    if (row) {
      log.info({ classId: row.id, inviteCode: row.inviteCode, slugs }, "class created")
      return row
    }
  }
  throw new Error("could not allocate a unique invite code")
}

export async function teacherOwnsClass(classId: string, teacherId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: classroom.id })
    .from(classroom)
    .where(and(eq(classroom.id, classId), eq(classroom.teacherId, teacherId)))
    .limit(1)
  return !!row
}

// `anyOwner` (admins) skips the teacher-ownership filter so any class matches.
export async function getOwnedClass(classId: string, teacherId: string, anyOwner = false): Promise<ClassRow | null> {
  const [cls] = await db
    .select()
    .from(classroom)
    .where(anyOwner ? eq(classroom.id, classId) : and(eq(classroom.id, classId), eq(classroom.teacherId, teacherId)))
  return cls ?? null
}

// Admins (`all`) see every teacher's classes; teachers see only their own.
export async function listClassesForTeacher(teacherId: string, all = false) {
  const rows = await db
    .select({ cls: classroom, teacherName: user.name })
    .from(classroom)
    .leftJoin(user, eq(user.id, classroom.teacherId))
    .where(all ? undefined : eq(classroom.teacherId, teacherId))
    .orderBy(desc(classroom.createdAt))

  const counts = await db
    .select({ classId: enrollment.classId, n: count() })
    .from(enrollment)
    .where(inArray(enrollment.classId, rows.map((r) => r.cls.id)))
    .groupBy(enrollment.classId)
  const countMap = new Map(counts.map((c) => [c.classId, c.n]))

  return rows.map((r) => ({
    ...r.cls,
    studentCount: countMap.get(r.cls.id) ?? 0,
    teacherName: r.teacherName,
  }))
}

export async function getClassDetail(cls: ClassRow) {
  const classId = cls.id
  const roster = await db
    .select({
      userId: enrollment.userId,
      displayName: enrollment.displayName,
      joinedAt: enrollment.joinedAt,
      lastSeenAt: enrollment.lastSeenAt,
    })
    .from(enrollment)
    .where(eq(enrollment.classId, classId))
    .orderBy(desc(enrollment.joinedAt))

  const sessions = await db
    .select()
    .from(tutorialSession)
    .where(eq(tutorialSession.classId, classId))

  const byUser = new Map<string, { started: number; current: string | null }>()
  for (const ts of sessions) {
    const agg = byUser.get(ts.userId) ?? { started: 0, current: null }
    agg.started++
    if (!ts.endedAt) agg.current = ts.slug
    byUser.set(ts.userId, agg)
  }

  const students = roster.map((r) => {
    const agg = byUser.get(r.userId) ?? { started: 0, current: null }
    return { ...r, tutorialsStarted: agg.started, currentTutorial: agg.current }
  })

  return {
    class: cls,
    students,
    totals: {
      joined: students.length,
      started: students.filter((s) => s.tutorialsStarted > 0).length,
      inTutorial: students.filter((s) => s.currentTutorial).length,
    },
  }
}

// Does not affect enrolled students; joinClass enforces the flag.
export async function setClassJoinOpen(classId: string, joinOpen: boolean): Promise<void> {
  await db.update(classroom).set({ joinOpen }).where(eq(classroom.id, classId))
  log.info({ classId, joinOpen }, "class join toggled")
}

export interface JoinResult {
  status: 200 | 400 | 403 | 404 | 410 | 500
  body: Record<string, unknown>
  setCookie?: string
}

export async function joinClass(code: string, headers: Headers): Promise<JoinResult> {
  const norm = code.trim().toUpperCase()
  if (!norm) return { status: 400, body: { error: "Invite code required" } }

  const [cls] = await db
    .select()
    .from(classroom)
    .where(and(eq(classroom.inviteCode, norm), eq(classroom.status, "active")))
  if (!cls) return { status: 404, body: { error: "Invalid or inactive invite code" } }
  if (cls.expiresAt.getTime() <= Date.now()) return { status: 410, body: { error: "This class has ended" } }

  // Resume only if already enrolled in this class (a page refresh). Anonymous students belong to exactly one class.
  const existing = await auth.api.getSession({ headers }).catch(() => null)
  if (existing?.user) {
    const [enr] = await db
      .select()
      .from(enrollment)
      .where(and(eq(enrollment.classId, cls.id), eq(enrollment.userId, existing.user.id)))
    if (enr) {
      return { status: 200, body: { classId: cls.id, className: cls.name, displayName: enr.displayName, resumed: true } }
    }
  }

  // Checked after the resume branch, so closing the roster never locks out a student who reloads.
  if (!cls.joinOpen) {
    return { status: 403, body: { error: "This class is not accepting new students" } }
  }

  const r = await auth.api.signInAnonymous({ returnHeaders: true, headers })
  const newUser = r.response?.user
  if (!newUser) return { status: 500, body: { error: "Failed to create student session" } }

  const displayName = generateStudentName(cls.name)
  await db.update(user).set({ name: displayName }).where(eq(user.id, newUser.id))
  await db.insert(enrollment).values({ classId: cls.id, userId: newUser.id, displayName })

  return {
    status: 200,
    body: { classId: cls.id, className: cls.name, displayName },
    setCookie: r.headers.get("set-cookie") ?? undefined,
  }
}

export interface ExtendResult {
  class: ClassRow
  // True when the requested increase was capped by CLASS_MAX_DURATION_MINUTES.
  clamped: boolean
  // Minutes; 0 means uncapped.
  maxDurationMinutes: number
}

// Extends from the later of now and the current expiry, clamped to the max lifetime from createdAt. Returns null if the class is missing or ended.
export async function extendClass(classId: string, addMinutes: number): Promise<ExtendResult | null> {
  const [cls] = await db.select().from(classroom).where(eq(classroom.id, classId))
  if (!cls || cls.status !== "active") return null

  const add = Math.max(Math.round(addMinutes), 1)
  const base = Math.max(Date.now(), cls.expiresAt.getTime())
  const requested = base + add * 60_000
  let next = requested
  let clamped = false
  if (MAX_DURATION_MIN > 0) {
    const cap = cls.createdAt.getTime() + MAX_DURATION_MIN * 60_000
    if (next > cap) {
      // Never move the expiry earlier than it already is, even at the cap.
      next = Math.max(cap, cls.expiresAt.getTime())
      clamped = next < requested
    }
  }

  const expiresAt = new Date(next)
  await db.update(classroom).set({ expiresAt }).where(eq(classroom.id, classId))
  log.info({ classId, addMinutes: add, expiresAt, clamped }, "class extended")
  return { class: { ...cls, expiresAt }, clamped, maxDurationMinutes: MAX_DURATION_MIN }
}

export async function endClass(classId: string): Promise<void> {
  await db.update(classroom).set({ status: "ended", endedAt: new Date() }).where(eq(classroom.id, classId))
  await cleanupSessionsForClass(classId)
  await closeOpenTutorialSessions(classId)

  const enrolled = await db
    .select({ userId: enrollment.userId })
    .from(enrollment)
    .where(eq(enrollment.classId, classId))
  const userIds = enrolled.map((e) => e.userId)
  if (userIds.length > 0) {
    await db.delete(session).where(inArray(session.userId, userIds))
  }
  log.info({ classId, students: userIds.length }, "class ended")
}

// Anonymous students belong to exactly one class, so their user rows are deleted with it.
export async function deleteClass(classId: string): Promise<void> {
  const enrolled = await db
    .select({ userId: enrollment.userId })
    .from(enrollment)
    .where(eq(enrollment.classId, classId))
  const studentIds = enrolled.map((e) => e.userId)

  await endClass(classId)
  await db.delete(classroom).where(eq(classroom.id, classId))

  let deletedStudents = 0
  if (studentIds.length > 0) {
    const removed = await db
      .delete(user)
      .where(and(inArray(user.id, studentIds), eq(user.isAnonymous, true)))
      .returning({ id: user.id })
    deletedStudents = removed.length
  }
  log.info({ classId, deletedStudents }, "class deleted")
}

export async function getActiveEnrollmentForUser(userId: string) {
  const rows = await db
    .select({ enrollment, class: classroom })
    .from(enrollment)
    .innerJoin(classroom, eq(enrollment.classId, classroom.id))
    .where(and(eq(enrollment.userId, userId), eq(classroom.status, "active"), gt(classroom.expiresAt, new Date())))
    .orderBy(desc(enrollment.joinedAt))
    .limit(1)
  return rows[0] ?? null
}

/** Stamps enrollment.lastSeenAt for the roster. The WHERE clause limits it to one row change a minute per student. */
export function touchEnrollment(userId: string): void {
  const now = Date.now()
  db.update(enrollment)
    .set({ lastSeenAt: new Date(now) })
    .where(and(eq(enrollment.userId, userId), lte(enrollment.lastSeenAt, new Date(now - 60_000))))
    .catch((err) => log.warn({ err, userId }, "updating lastSeenAt failed"))
}

export async function findExpiredActiveClasses(): Promise<string[]> {
  const rows = await db
    .select({ id: classroom.id })
    .from(classroom)
    .where(and(eq(classroom.status, "active"), lte(classroom.expiresAt, new Date())))
  return rows.map((r) => r.id)
}

async function closeOpenTutorialSessions(classId: string): Promise<void> {
  await db
    .update(tutorialSession)
    .set({ endedAt: new Date() })
    .where(and(eq(tutorialSession.classId, classId), isNull(tutorialSession.endedAt)))
}
