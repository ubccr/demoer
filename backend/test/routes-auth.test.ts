import { describe, it, expect } from "vitest"
import { eq } from "drizzle-orm"
import { db, schema } from "../src/db/index.js"
import { createPasswordLink, ensureAdmin } from "../src/admin-bootstrap.js"
import { PENDING_BAN_REASON } from "../../shared/roles.js"
import { client, signedInAs, PASSWORD } from "./helpers.js"

describe("registration and approval", () => {
  it("creates a banned account and no session", async () => {
    const c = client()
    const res = await c.post("/api/auth/sign-up/email", { email: "new@example.test", password: PASSWORD, name: "New" })
    expect(res.status).toBe(200)
    expect((await c.get("/api/me")).json).toEqual({ user: null })

    const row = db.select().from(schema.user).where(eq(schema.user.email, "new@example.test")).get()
    expect(row).toMatchObject({ role: "user", banned: true, banReason: PENDING_BAN_REASON, isAnonymous: false })
  })

  it("refuses sign-in until an admin enables the account", async () => {
    const c = client()
    const refused = await c.post("/api/auth/sign-in/email", { email: "new@example.test", password: PASSWORD })
    expect(refused.status).toBe(403)
    expect(refused.json.code).toBe("BANNED_USER")

    const admin = await signedInAs("admin")
    const { id } = db.select().from(schema.user).where(eq(schema.user.email, "new@example.test")).get()!
    expect((await admin.post("/api/auth/admin/unban-user", { userId: id })).status).toBe(200)

    expect((await c.post("/api/auth/sign-in/email", { email: "new@example.test", password: PASSWORD })).status).toBe(200)
    expect((await c.get("/api/me")).json.user).toMatchObject({ name: "New", role: "user", isAnonymous: false })
  })

  it("keeps the admin plugin's endpoints away from non-admins", async () => {
    const teacher = await signedInAs("teacher")
    expect((await teacher.get("/api/auth/admin/list-users")).status).toBe(403)
  })
})

describe("the first admin", () => {
  it("sets a password through a one-time link", async () => {
    const { userId, outcome } = ensureAdmin("root@example.test")
    expect(outcome).toBe("created")
    expect(ensureAdmin("root@example.test").outcome).toBe("unchanged")

    const link = await createPasswordLink(userId)
    const token = new URL(link.url).hash.replace("#token=", "")
    const c = client()
    expect((await c.post("/api/auth/reset-password", { token, newPassword: PASSWORD })).status).toBe(200)
    expect((await c.post("/api/auth/reset-password", { token, newPassword: "another password" })).status).toBe(400)
    expect((await c.post("/api/auth/sign-in/email", { email: "root@example.test", password: PASSWORD })).status).toBe(200)
    expect((await c.get("/api/me")).json.user.role).toBe("admin")
  })

  it("invalidates the earlier link when a new one is issued", async () => {
    const { userId } = ensureAdmin("root@example.test")
    const first = new URL((await createPasswordLink(userId)).url).hash.replace("#token=", "")
    await createPasswordLink(userId)
    expect((await client().post("/api/auth/reset-password", { token: first, newPassword: PASSWORD })).status).toBe(400)
  })

  it("promotes an existing account and lifts its ban", () => {
    const row = db.select().from(schema.user).where(eq(schema.user.email, "new@example.test")).get()!
    db.update(schema.user).set({ banned: true }).where(eq(schema.user.id, row.id)).run()
    expect(ensureAdmin("new@example.test").outcome).toBe("promoted")
    expect(db.select().from(schema.user).where(eq(schema.user.id, row.id)).get()).toMatchObject({ role: "admin", banned: false })
  })

  it("keeps the public password-reset request disabled", async () => {
    const res = await client().post("/api/auth/request-password-reset", { email: "root@example.test" })
    expect(res.status).toBe(400)
  })
})

describe("request checks", () => {
  it("refuses a write from another origin and allows one with no Origin", async () => {
    const admin = await signedInAs("admin", "origin-admin")
    expect((await admin.post("/api/sessions", { slug: "x" }, { origin: "http://evil.example" })).status).toBe(403)
    // A proxy subdomain serves learner-controlled content, so it is not an allowed origin either.
    expect((await admin.post("/api/sessions", { slug: "x" }, { origin: "http://web-80-abc.localhost:3000" })).status).toBe(403)
    expect((await admin.get("/api/me", { origin: "http://evil.example" })).status).toBe(200)
    expect((await admin.post("/api/sessions", { slug: "missing" }, { origin: "" })).status).toBe(404)
  })

  it("rate-limits sign-in attempts per address", async () => {
    const c = client()
    const statuses: number[] = []
    for (let i = 0; i < 12; i++) {
      statuses.push((await c.post("/api/auth/sign-in/email", { email: "nobody@example.test", password: "wrong password" })).status)
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true)
    expect(statuses.slice(10)).toEqual([429, 429])
    // Another address has its own bucket.
    expect((await client().post("/api/auth/sign-in/email", { email: "nobody@example.test", password: "wrong password" })).status).toBe(401)
  })

  it("requires a signed-in user and admin rights where they apply", async () => {
    const anon = client()
    for (const path of ["/api/tutorials", "/api/sessions/mine", "/api/authoring/tutorials", "/api/classes"]) {
      expect((await anon.get(path)).status, path).toBe(401)
    }
    const teacher = await signedInAs("teacher", "plain-teacher")
    for (const path of ["/api/status", "/api/events", "/api/containers/abc/logs"]) {
      expect((await teacher.get(path)).status, path).toBe(403)
    }
    const user = await signedInAs("user", "plain-user")
    expect((await user.get("/api/authoring/tutorials")).status).toBe(403)
    expect((await user.get("/api/classes")).status).toBe(403)
  })

  it("reports capabilities for the caller's role", async () => {
    const teacher = await signedInAs("teacher", "cap-teacher")
    expect((await teacher.get("/api/me")).json.capabilities).toMatchObject({ canAuthor: true, canEditCompose: true, canOverrideComposeLint: false })
    const user = await signedInAs("user", "cap-user")
    expect((await user.get("/api/me")).json.capabilities).toMatchObject({ canAuthor: false, canEditCompose: false })
  })
})

describe("session routes without Docker", () => {
  it("validates the launch body and answers 404 for an unknown tutorial or session", async () => {
    const user = await signedInAs("user", "launcher")
    const bad = await user.post("/api/sessions", {})
    expect(bad.status).toBe(400)
    expect(bad.json.error).toMatch(/slug/)
    expect((await user.post("/api/sessions", { slug: "missing" })).status).toBe(404)
    expect((await user.get("/api/sessions/does-not-exist")).status).toBe(404)
    expect((await user.post("/api/sessions/does-not-exist/delete")).status).toBe(404)
    expect((await user.get("/api/sessions/does-not-exist/launch")).status).toBe(404)
    expect((await user.get("/api/sessions/mine")).json).toEqual([])
  })

  it("refuses a terminal WebSocket request without a session id, a login or an allowed origin", async () => {
    const anon = client()
    expect((await anon.get("/ws/session")).status).toBe(400)
    expect((await anon.get("/ws/session?id=abc")).status).toBe(401)
    expect((await anon.get("/ws/session?id=abc", { origin: "http://evil.example" })).status).toBe(403)
    expect((await anon.get("/ws/container-exec?container=abc")).status).toBe(401)
  })
})
