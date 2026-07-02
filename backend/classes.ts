import { and, count, desc, eq, inArray, isNull } from "drizzle-orm"
import { db, schema } from "./db/index.js"
import { auth } from "./auth.js"
import { generateInviteCode, generateStudentName } from "./usernames.js"
import { listTutorials } from "./tutorials.js"
import { cleanupSessionsForClass } from "./sessions.js"
import { classLog as log } from "./debug.js"

const { classroom, enrollment, user, session, tutorialSession } = schema

// Upper bound on a class's lifetime, clamped in createClass. Overridable via
// CLASS_MAX_DURATION_MINUTES; defaults to 24 hours. Set to 0 (or blank) for no cap.
const rawMaxDuration = process.env.CLASS_MAX_DURATION_MINUTES
const MAX_DURATION_MIN =
  rawMaxDuration === undefined || rawMaxDuration === "" ? 24 * 60 : Number(rawMaxDuration)

export interface CreateClassInput {
  teacherId: string
  name: string
  tutorialSlugs: string[]
  durationMinutes: number
}

export async function createClass(input: CreateClassInput) {
  const valid = new Set(listTutorials().map((t) => t.slug))
  const slugs = input.tutorialSlugs.filter((s) => valid.has(s))
  if (slugs.length === 0) throw new Error("no valid tutorials selected")

  const requested = Math.max(Math.round(input.durationMinutes), 1)
  const duration = MAX_DURATION_MIN > 0 ? Math.min(requested, MAX_DURATION_MIN) : requested
  const expiresAt = new Date(Date.now() + duration * 60_000)

  // Find an unused invite code (collisions are rare; retry a few times).
  // Give up loudly rather than letting the unique constraint produce an
  // opaque DB error.
  let inviteCode: string | null = null
  for (let i = 0; i < 5 && !inviteCode; i++) {
    const candidate = generateInviteCode()
    const clash = await db
      .select({ id: classroom.id })
      .from(classroom)
      .where(eq(classroom.inviteCode, candidate))
      .limit(1)
    if (clash.length === 0) inviteCode = candidate
  }
  if (!inviteCode) throw new Error("could not allocate a unique invite code")

  const id = crypto.randomUUID()
  await db.insert(classroom).values({
    id,
    name: input.name.trim() || "Untitled class",
    teacherId: input.teacherId,
    inviteCode,
    tutorialSlugs: slugs,
    status: "active",
    expiresAt,
  })
  const [row] = await db.select().from(classroom).where(eq(classroom.id, id))
  log.info({ classId: id, inviteCode, slugs }, "class created")
  return row
}

export async function getOwnedClass(classId: string, teacherId: string) {
  const [cls] = await db
    .select()
    .from(classroom)
    .where(and(eq(classroom.id, classId), eq(classroom.teacherId, teacherId)))
  return cls ?? null
}

export async function listClassesForTeacher(teacherId: string) {
  const rows = await db
    .select()
    .from(classroom)
    .where(eq(classroom.teacherId, teacherId))
    .orderBy(desc(classroom.createdAt))

  const counts = await db
    .select({ classId: enrollment.classId, n: count() })
    .from(enrollment)
    .groupBy(enrollment.classId)
  const countMap = new Map(counts.map((c) => [c.classId, Number(c.n)]))

  return rows.map((c) => ({ ...c, studentCount: countMap.get(c.id) ?? 0 }))
}

// Teacher-facing class status: roster + per-student tutorial activity.
export async function getClassDetail(classId: string, teacherId: string) {
  const [cls] = await db
    .select()
    .from(classroom)
    .where(and(eq(classroom.id, classId), eq(classroom.teacherId, teacherId)))
  if (!cls) return null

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

export interface JoinResult {
  status: 200 | 400 | 404 | 410 | 500
  body: Record<string, unknown>
  setCookie?: string
}

// Validate an invite code and grant the caller an anonymous student session.
// Resumes the caller's identity if they're already enrolled in this class.
export async function joinClass(code: string, headers: Headers): Promise<JoinResult> {
  const norm = code.trim().toUpperCase()
  if (!norm) return { status: 400, body: { error: "Invite code required" } }

  const [cls] = await db
    .select()
    .from(classroom)
    .where(and(eq(classroom.inviteCode, norm), eq(classroom.status, "active")))
  if (!cls) return { status: 404, body: { error: "Invalid or inactive invite code" } }
  if (cls.expiresAt.getTime() <= Date.now()) return { status: 410, body: { error: "This class has ended" } }

  // Resume the caller's identity only if they're already enrolled in this
  // class (e.g. a page refresh). Anonymous students belong to exactly one
  // class, so any other case mints a fresh student below.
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

  // Mint a fresh anonymous student.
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

// End a class: mark ended, tear down live containers, revoke student sessions.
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

// Permanently delete a class. Ends it first (tears down containers + revokes
// student sessions), then removes it; enrollments and tutorial_session rows
// cascade via their foreign keys. Anonymous students belong to exactly one
// class (a fresh account is minted each time someone joins with a code), so
// their user rows are deleted alongside the class.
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

// The caller's current active (non-expired) class enrollment, if any.
export async function getActiveEnrollmentForUser(userId: string) {
  const rows = await db
    .select({ enrollment, class: classroom })
    .from(enrollment)
    .innerJoin(classroom, eq(enrollment.classId, classroom.id))
    .where(and(eq(enrollment.userId, userId), eq(classroom.status, "active")))
    .orderBy(desc(enrollment.joinedAt))
    .limit(1)
  const row = rows[0]
  if (!row) return null
  if (row.class.expiresAt.getTime() <= Date.now()) return null
  return row
}

// Active classes whose expiry has passed — for the background sweeper.
export async function findExpiredActiveClasses() {
  const now = new Date()
  const rows = await db
    .select({ id: classroom.id, expiresAt: classroom.expiresAt })
    .from(classroom)
    .where(eq(classroom.status, "active"))
  return rows.filter((r) => r.expiresAt.getTime() <= now.getTime()).map((r) => r.id)
}

// Mark any tutorial_session rows still open for a class as ended.
async function closeOpenTutorialSessions(classId: string): Promise<void> {
  await db
    .update(tutorialSession)
    .set({ endedAt: new Date() })
    .where(and(eq(tutorialSession.classId, classId), isNull(tutorialSession.endedAt)))
}
