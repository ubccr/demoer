import { describe, it, expect, beforeAll } from "vitest"
import { eq } from "drizzle-orm"
import { db, schema } from "../src/db/index.js"
import { findExpiredActiveClasses } from "../src/classes.js"
import { client, signedInAs, type Client } from "./helpers.js"

let teacher: Client
let otherTeacher: Client
let admin: Client
let cls: { id: string; inviteCode: string }

beforeAll(async () => {
  teacher = await signedInAs("teacher")
  otherTeacher = await signedInAs("teacher", "other-teacher")
  admin = await signedInAs("admin")
})

describe("creating a class", () => {
  it("needs at least one tutorial that exists and is published", async () => {
    const none = await teacher.post("/api/classes", { name: "Empty", tutorialSlugs: [] })
    expect(none.status).toBe(400)
    expect(none.json.error).toMatch(/at least one/)
    expect((await teacher.post("/api/classes", { name: "Ghost", tutorialSlugs: ["missing"] })).status).toBe(400)
  })

  it("keeps only the valid tutorials and issues an invite code", async () => {
    const res = await teacher.post("/api/classes", { name: " Intro ", tutorialSlugs: ["disk-one", "missing"], durationMinutes: 30 })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ name: "Intro", tutorialSlugs: ["disk-one"], status: "active", joinOpen: true })
    expect(res.json.inviteCode).toMatch(/^[A-HJ-NP-Z2-9]{6}$/)
    cls = res.json
  })

  it("shows a class to its teacher and to admins, not to another teacher", async () => {
    expect((await teacher.get("/api/classes")).json).toHaveLength(1)
    expect((await otherTeacher.get("/api/classes")).json).toEqual([])
    expect((await admin.get("/api/classes")).json[0]).toMatchObject({ id: cls.id, teacherName: "teacher", studentCount: 0 })
    expect((await otherTeacher.get(`/api/classes/${cls.id}`)).status).toBe(404)
    expect((await otherTeacher.post(`/api/classes/${cls.id}/end`)).status).toBe(404)
    expect((await admin.get(`/api/classes/${cls.id}`)).status).toBe(200)
  })
})

describe("joining", () => {
  let student: Client

  it("rejects an empty or unknown code", async () => {
    expect((await client().post("/api/classes/join", {})).status).toBe(400)
    expect((await client().post("/api/classes/join", { code: "ZZZZZZ" })).status).toBe(404)
  })

  it("creates an anonymous student account, whatever the case of the code", async () => {
    student = client()
    const res = await student.post("/api/classes/join", { code: cls.inviteCode.toLowerCase() })
    expect(res.status).toBe(200)
    expect(res.json.displayName).toMatch(/^intro-[a-z]+-[a-z]+-\d\d$/)

    const me = (await student.get("/api/me")).json
    expect(me.user).toMatchObject({ role: "student", isAnonymous: true, name: res.json.displayName })
    expect(me.activeClass).toMatchObject({ id: cls.id, name: "Intro" })
    expect(me.capabilities.canAuthor).toBe(false)
  })

  it("limits a student to the class's tutorials", async () => {
    expect((await student.get("/api/tutorials")).json.map((t: { slug: string }) => t.slug)).toEqual(["disk-one"])
    expect((await student.get("/api/tutorials/disk-one")).status).toBe(200)
    expect((await student.get("/api/tutorials/disk-two")).status).toBe(403)
    expect((await student.get("/api/content/disk-two/assets/x.png")).status).toBe(403)
    expect((await student.post("/api/sessions", { slug: "disk-two" })).status).toBe(403)
    expect((await student.get("/api/classes")).status).toBe(403)
    expect((await student.get("/api/authoring/tutorials")).status).toBe(403)
  })

  it("shows the student on the roster and stamps when they were last seen", async () => {
    const before = db.select().from(schema.enrollment).where(eq(schema.enrollment.classId, cls.id)).get()!
    // touchEnrollment changes the row at most once a minute, so age it first.
    db.update(schema.enrollment).set({ lastSeenAt: new Date(Date.now() - 10 * 60_000) }).where(eq(schema.enrollment.id, before.id)).run()
    await student.get("/api/me")
    const after = db.select().from(schema.enrollment).where(eq(schema.enrollment.id, before.id)).get()!
    expect(Date.now() - after.lastSeenAt.getTime()).toBeLessThan(5_000)

    const detail = (await teacher.get(`/api/classes/${cls.id}`)).json
    expect(detail.totals).toEqual({ joined: 1, started: 0, inTutorial: 0 })
    expect(detail.students[0]).toMatchObject({ displayName: before.displayName, tutorialsStarted: 0, currentTutorial: null })
  })

  it("closes to new students while letting an enrolled one back in", async () => {
    expect((await teacher.post(`/api/classes/${cls.id}/join-open`, { open: "no" })).status).toBe(400)
    expect((await teacher.post(`/api/classes/${cls.id}/join-open`, { open: false })).json).toEqual({ ok: true, joinOpen: false })
    expect((await client().post("/api/classes/join", { code: cls.inviteCode })).status).toBe(403)
    expect((await student.post("/api/classes/join", { code: cls.inviteCode })).json).toMatchObject({ resumed: true })
    await teacher.post(`/api/classes/${cls.id}/join-open`, { open: true })
  })

  it("rate-limits join attempts per address", async () => {
    const guesser = client()
    const statuses: number[] = []
    for (let i = 0; i < 17; i++) statuses.push((await guesser.post("/api/classes/join", { code: "AAAAAA" })).status)
    expect(statuses.slice(0, 15).every((s) => s === 404)).toBe(true)
    expect(statuses.slice(15)).toEqual([429, 429])
  })

  it("extends the class, capped at the maximum duration", async () => {
    expect((await teacher.post(`/api/classes/${cls.id}/extend`, { minutes: 0 })).status).toBe(400)
    const extended = await teacher.post(`/api/classes/${cls.id}/extend`, { minutes: 15 })
    expect(extended.json).toMatchObject({ ok: true, clamped: false })
    const capped = await teacher.post(`/api/classes/${cls.id}/extend`, { minutes: 100_000 })
    expect(capped.json).toMatchObject({ clamped: true, maxDurationMinutes: 1440 })
  })

  it("ends the class: the student is signed out and the code stops working", async () => {
    expect((await teacher.post(`/api/classes/${cls.id}/end`)).status).toBe(200)
    expect((await student.get("/api/me")).json).toEqual({ user: null })
    expect((await client().post("/api/classes/join", { code: cls.inviteCode })).status).toBe(404)
    expect((await teacher.post(`/api/classes/${cls.id}/extend`, { minutes: 5 })).status).toBe(409)
    expect((await teacher.get(`/api/classes/${cls.id}`)).json.class.status).toBe("ended")
  })

  it("deletes the class together with its anonymous students", async () => {
    const students = () => db.select().from(schema.user).where(eq(schema.user.role, "student")).all().length
    expect(students()).toBe(1)
    expect((await teacher.post(`/api/classes/${cls.id}/delete`)).status).toBe(200)
    expect(students()).toBe(0)
    expect((await teacher.get("/api/classes")).json).toEqual([])
  })
})

describe("expiry", () => {
  it("finds active classes past their end, and stops admitting or serving their students", async () => {
    const created = (await teacher.post("/api/classes", { name: "Short", tutorialSlugs: ["disk-one"], durationMinutes: 5 })).json
    const student = client()
    await student.post("/api/classes/join", { code: created.inviteCode })
    expect(await findExpiredActiveClasses()).toEqual([])

    db.update(schema.classroom).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.classroom.id, created.id)).run()
    expect(await findExpiredActiveClasses()).toEqual([created.id])
    expect((await client().post("/api/classes/join", { code: created.inviteCode })).status).toBe(410)
    expect((await student.get("/api/me")).json.activeClass).toBeNull()
    expect((await student.get("/api/tutorials")).json).toEqual([])
  })
})
