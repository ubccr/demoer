import { describe, it, expect, beforeAll, vi } from "vitest"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { getLaunchSpec } from "../src/tutorials/tutorials.js"
import { app } from "../src/app.js"
import { signedInAs, type Client } from "./helpers.js"

// This suite runs without Docker, so the compose files below are written in the long forms that `docker compose config` would print. backend/e2e covers the real resolution.
vi.mock("../src/sessions/docker.js", async (original) => ({
  ...(await original<typeof import("../src/sessions/docker.js")>()),
  composeConfig: async (source: { text: string }) => (await import("yaml")).parse(source.text),
}))

const SAFE_COMPOSE = `services:
  shell:
    image: alpine:3.21
    mem_limit: 256m
    cpus: "0.5"
    pids_limit: 128
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    network_mode: none
    tty: true
    stdin_open: true
`
const UNSAFE_COMPOSE = SAFE_COMPOSE.replace("    tty: true", "    privileged: true\n    tty: true")

let teacher: Client
let admin: Client
const base = "/api/authoring/tutorials"

beforeAll(async () => {
  teacher = await signedInAs("teacher")
  admin = await signedInAs("admin")
})

async function create(slug: string) {
  const res = await teacher.post(base, { slug, title: `Title of ${slug}` })
  expect(res.status).toBe(201)
  return (await teacher.get(`${base}/${slug}`)).json
}

describe("creating tutorials", () => {
  it("creates a draft with a starter page and compose file, and no directory", async () => {
    const detail = await create("first")
    expect(detail).toMatchObject({ slug: "first", title: "Title of first", status: "draft", pageCount: 1, configRev: 1, composeRev: 1, pagesRev: 1 })
    expect(detail.pages).toHaveLength(1)
    expect(existsSync(join(process.env.CONTENT_DIR!, "first"))).toBe(false)
  })

  it("normalises the slug and rejects bad, taken and on-disk names", async () => {
    expect((await teacher.post(base, { slug: "  MixedCase " })).json.slug).toBe("mixedcase")
    expect((await teacher.post(base, { slug: "has space" })).status).toBe(400)
    expect((await teacher.post(base, { slug: "api" })).status).toBe(400)
    expect((await teacher.post(base, { slug: "first" })).status).toBe(409)
    expect((await teacher.post(base, { slug: "disk-one" })).status).toBe(409)
  })

  it("stops at the per-author limit", async () => {
    // MAX_TUTORIALS_PER_AUTHOR is 3 in the test environment; "first" and "mixedcase" are two.
    expect((await teacher.post(base, { slug: "third" })).status).toBe(201)
    const refused = await teacher.post(base, { slug: "fourth" })
    expect(refused.status).toBe(409)
    expect(refused.json.error).toMatch(/limit/)
  })

  it("lists database tutorials as editable and disk-only ones as importable", async () => {
    const { tutorials } = (await teacher.get(base)).json
    const bySlug = Object.fromEntries(tutorials.map((t: { slug: string }) => [t.slug, t]))
    expect(bySlug.first).toMatchObject({ status: "draft", editable: true, pageCount: 1 })
    expect(bySlug["disk-one"]).toMatchObject({ status: "disk", editable: false })
  })
})

describe("settings", () => {
  it("validates, saves, and reports a conflict with the current values", async () => {
    const empty = await teacher.post(`${base}/first/config`, { rev: 1, title: " " })
    expect(empty.status).toBe(400)
    expect(empty.json.error).toMatch(/title/)
    expect((await teacher.post(`${base}/first/config`, { rev: 1, title: "x", difficulty: "expert" })).status).toBe(400)
    expect((await teacher.post(`${base}/first/config`, { rev: 1, title: "x", tags: ["bad/tag"] })).status).toBe(400)
    expect((await teacher.post(`${base}/first/config`, { title: "x" })).status).toBe(400)

    const saved = await teacher.post(`${base}/first/config`, { rev: 1, title: "Renamed", tags: ["a", " a ", "b"], difficulty: "beginner", primary: "shell" })
    expect(saved.json).toEqual({ rev: 2 })
    expect((await teacher.get(`${base}/first`)).json).toMatchObject({ title: "Renamed", tags: ["a", "b"], primary: "shell", configRev: 2 })

    const stale = await teacher.post(`${base}/first/config`, { rev: 1, title: "Lost" })
    expect(stale.status).toBe(409)
    expect(stale.json).toMatchObject({ code: "stale_revision", doc: "config", yourRev: 1, currentRev: 2, current: { title: "Renamed", status: "draft" } })
  })
})

describe("pages", () => {
  it("saves, conflicts, adds, reorders and deletes", async () => {
    const detail = (await teacher.get(`${base}/first`)).json
    const first = detail.pages[0].id

    expect((await teacher.post(`${base}/first/pages/${first}`, { rev: 1, content: "# v2", title: "Intro" })).json).toEqual({ rev: 2 })
    expect((await teacher.get(`${base}/first/pages/${first}`)).json).toMatchObject({ content: "# v2", title: "Intro", rev: 2, position: 1 })

    const stale = await teacher.post(`${base}/first/pages/${first}`, { rev: 1, content: "# lost" })
    expect(stale.status).toBe(409)
    expect(stale.json).toMatchObject({ doc: `page:${first}`, currentRev: 2, current: { content: "# v2", title: "Intro" } })

    const added = await teacher.post(`${base}/first/pages`, { pagesRev: 1, title: "Two", content: "second" })
    expect(added.status).toBe(201)
    expect(added.json).toMatchObject({ pagesRev: 2, page: { position: 2, title: "Two" } })
    const second = added.json.page.id

    expect((await teacher.post(`${base}/first/pages/reorder`, { pagesRev: 2, order: [second, first] })).json).toEqual({ pagesRev: 3 })
    expect((await teacher.post(`${base}/first/pages/reorder`, { pagesRev: 3, order: [second] })).status).toBe(400)
    const staleOrder = await teacher.post(`${base}/first/pages/reorder`, { pagesRev: 2, order: [first, second] })
    expect(staleOrder.status).toBe(409)
    expect(staleOrder.json).toMatchObject({ doc: "pages", currentRev: 3 })
    expect(staleOrder.json.current.pages.map((p: { id: string }) => p.id)).toEqual([second, first])

    expect((await teacher.post(`${base}/first/pages/${first}/delete`, { pagesRev: 3 })).json).toEqual({ pagesRev: 4 })
    expect((await teacher.post(`${base}/first/pages/${second}/delete`, { pagesRev: 4 })).status).toBe(400)
    expect((await teacher.post(`${base}/first/pages/nope/delete`, { pagesRev: 4 })).status).toBe(404)
  })

  it("does not reach a page through another tutorial's URL", async () => {
    const third = (await teacher.get(`${base}/third`)).json
    const foreign = third.pages[0].id
    expect((await teacher.get(`${base}/first/pages/${foreign}`)).status).toBe(404)
    expect((await teacher.post(`${base}/first/pages/${foreign}`, { rev: 1, content: "x" })).status).toBe(404)
    expect((await teacher.get(`${base}/first/history?pageId=${foreign}`)).status).toBe(404)
  })

  it("refuses an oversized page", async () => {
    const page = (await teacher.get(`${base}/third`)).json.pages[0].id
    const res = await teacher.post(`${base}/third/pages/${page}`, { rev: 1, content: "x".repeat(513 * 1024) })
    expect(res.status).toBe(400)
    expect(res.json.error).toMatch(/too large/)
  })

  it("keeps a history of saved versions", async () => {
    const page = (await teacher.get(`${base}/third`)).json.pages[0].id
    await teacher.post(`${base}/third/pages/${page}`, { rev: 1, content: "second version" })
    const history = (await teacher.get(`${base}/third/history?pageId=${page}`)).json
    expect(history.revisions).toHaveLength(1)
    const text = await teacher.get(`${base}/third/history/${history.revisions[0].id}`)
    expect(text.json).toEqual({ content: "second version" })
    expect((await teacher.get(`${base}/first/history/${history.revisions[0].id}`)).status).toBe(404)
  })
})

describe("the compose file", () => {
  it("reports lint with the document and lists the build context", async () => {
    const doc = (await teacher.get(`${base}/first/compose`)).json
    expect(doc).toMatchObject({ rev: 1, editable: true, canOverrideLint: false, lint: [], buildContext: [], liveSessions: 0 })
    expect((await admin.get(`${base}/first/compose`)).json.canOverrideLint).toBe(true)
  })

  it("saves clean text, and keeps the revision when nothing changed", async () => {
    const saved = await teacher.post(`${base}/first/compose`, { rev: 1, text: SAFE_COMPOSE })
    expect(saved.json).toMatchObject({ rev: 2, lint: [] })
    expect((await teacher.post(`${base}/first/compose`, { rev: 2, text: SAFE_COMPOSE })).json.rev).toBe(2)
    expect((await teacher.get(`${base}/first/history?doc=compose`)).json.revisions).toHaveLength(1)
  })

  it("rejects unparseable text outright, even for an admin who acknowledges it", async () => {
    const res = await admin.post(`${base}/first/compose`, { rev: 2, text: "services: [oops", acknowledge: ["invalid-yaml"] })
    expect(res.status).toBe(400)
  })

  it("blocks a lint error for a teacher and lets an admin acknowledge it", async () => {
    const blocked = await teacher.post(`${base}/first/compose`, { rev: 2, text: UNSAFE_COMPOSE, acknowledge: ["privileged"] })
    expect(blocked.status).toBe(422)
    expect(blocked.json).toMatchObject({ code: "lint_errors", canOverride: false })
    const ids = blocked.json.blocking.map((f: { id: string }) => f.id)
    expect(ids.length).toBeGreaterThan(0)

    const stillBlocked = await admin.post(`${base}/first/compose`, { rev: 2, text: UNSAFE_COMPOSE })
    expect(stillBlocked.status).toBe(422)
    expect(stillBlocked.json.canOverride).toBe(true)

    const overridden = await admin.post(`${base}/first/compose`, { rev: 2, text: UNSAFE_COMPOSE, acknowledge: ids })
    expect(overridden.json.rev).toBe(3)
  })

  it("reports a conflict with the current text", async () => {
    const stale = await teacher.post(`${base}/first/compose`, { rev: 1, text: SAFE_COMPOSE })
    expect(stale.status).toBe(409)
    expect(stale.json).toMatchObject({ doc: "compose", currentRev: 3 })
    expect(stale.json.current.text).toBe(UNSAFE_COMPOSE)
  })

  it("launches from the saved text, in the tutorial's container directory", () => {
    const spec = getLaunchSpec("first")
    expect(spec).toMatchObject({ composeText: UNSAFE_COMPOSE, primary: "shell", serviceOrder: ["shell"] })
    expect(spec?.dir).toBe(join(process.env.CONTENT_DIR!, "first", "container"))
    expect(existsSync(spec!.dir)).toBe(true)
  })
})

describe("publishing", () => {
  it("refuses a tutorial with unresolved lint findings, then publishes a clean one", async () => {
    const refused = await teacher.post(`${base}/first/publish`, { rev: 2, published: true })
    expect(refused.status).toBe(422)
    expect(refused.json.code).toBe("lint_unresolved")

    await teacher.post(`${base}/first/compose`, { rev: 3, text: SAFE_COMPOSE })
    const published = await teacher.post(`${base}/first/publish`, { rev: 2, published: true })
    expect(published.json).toEqual({ status: "published", rev: 3 })

    const stale = await teacher.post(`${base}/first/publish`, { rev: 2, published: false })
    expect(stale.status).toBe(409)
    expect(stale.json.current.status).toBe("published")
  })

  it("shows a draft to staff only", async () => {
    const user = await signedInAs("user", "reader")
    const visible = (await user.get("/api/tutorials")).json.map((t: { slug: string }) => t.slug)
    expect(visible).toContain("first")
    expect(visible).not.toContain("third")
    expect((await user.get("/api/tutorials/third")).status).toBe(404)
    expect((await user.post("/api/sessions", { slug: "third" })).status).toBe(403)
    expect((await teacher.get("/api/tutorials/third")).status).toBe(200)
  })
})

describe("images", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

  // Multipart, so it bypasses the JSON helper.
  async function upload(c: Client, slug: string, name: string, bytes: Buffer, query = "") {
    const form = new FormData()
    form.set("file", new File([new Uint8Array(bytes)], name))
    return c.raw(`${base}/${slug}/assets${query}`, form)
  }

  it("stores an image by its sniffed type and serves it to readers with safe headers", async () => {
    const res = await upload(teacher, "first", "shot one.png", PNG)
    expect(res.status).toBe(201)
    const { asset } = await res.json()
    expect(asset).toMatchObject({ name: "shot-one.png", contentType: "image/png", size: PNG.length })

    const reader = await signedInAs("user", "image-reader")
    const served = await reader.get("/api/content/first/assets/shot-one.png")
    expect(served.status).toBe(200)
    expect(served.headers.get("content-type")).toBe("image/png")
    expect(served.headers.get("x-content-type-options")).toBe("nosniff")
    expect(served.headers.get("content-security-policy")).toContain("sandbox")
    const cached = await reader.get("/api/content/first/assets/shot-one.png", { "if-none-match": served.headers.get("etag")! })
    expect(cached.status).toBe(304)
    expect((await reader.get("/api/content/first/assets/missing.png")).status).toBe(404)
  })

  it("rejects a non-image, and a duplicate name unless replacing", async () => {
    expect((await upload(teacher, "first", "page.png", Buffer.from("<svg onload=alert(1)>"))).status).toBe(415)
    expect((await upload(teacher, "first", "shot one.png", PNG)).status).toBe(409)
    expect((await upload(teacher, "first", "shot one.png", PNG, "?replace=true")).status).toBe(201)
  })

  it("asks for confirmation before deleting an image a page still uses", async () => {
    const detail = (await teacher.get(`${base}/first`)).json
    const asset = detail.assets[0]
    const page = detail.pages[0]
    await teacher.post(`${base}/first/pages/${page.id}`, { rev: page.rev, content: `![x](${asset.name})` })

    const warned = await teacher.post(`${base}/first/assets/${asset.id}/delete`)
    expect(warned.status).toBe(409)
    expect(warned.json).toMatchObject({ error: "still_referenced", referencedBy: [page.id] })
    expect((await teacher.post(`${base}/first/assets/${asset.id}/delete`, { force: true })).status).toBe(200)
    expect((await teacher.get(`${base}/first`)).json.assets).toEqual([])
  })
})

describe("import and delete", () => {
  it("imports a disk tutorial as a draft with its pages and compose text", async () => {
    const res = await teacher.post(`${base}/disk-one/import`)
    expect(res.status).toBe(200)
    expect(res.json.result).toMatchObject({ action: "imported", pages: 2 })
    expect((await teacher.get(`${base}/disk-one`)).json).toMatchObject({ status: "draft", title: "Disk One", primary: "shell", pageCount: 2 })
    expect((await teacher.get(`${base}/disk-one/compose`)).json.text).toContain("alpine:3.21")
    expect((await teacher.post(`${base}/disk-one/import`)).status).toBe(409)
    expect((await teacher.post(`${base}/no-such-dir/import`)).status).toBe(400)
  })

  it("lets only an admin delete, and only with the name confirmed", async () => {
    expect((await teacher.post(`${base}/third/delete`, { confirmSlug: "third" })).status).toBe(403)
    expect((await admin.post(`${base}/third/delete`, { confirmSlug: "wrong" })).status).toBe(400)
    expect((await admin.post(`${base}/third/delete`, { confirmSlug: "third" })).status).toBe(200)
    expect((await teacher.get(`${base}/third`)).status).toBe(404)
  })
})

describe("presence", () => {
  it("streams who is editing which document", async () => {
    const cookie = teacher.cookie()
    const res = await app.request(`${base}/first/presence/events`, { headers: { cookie } })
    expect(res.headers.get("content-type")).toContain("text/event-stream")
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    const read = async () => decoder.decode((await reader.read()).value)

    expect(await read()).toContain("event: presence\ndata: {}")
    await teacher.post(`${base}/first/presence`, { doc: "compose" })
    const update = await read()
    expect(update).toContain('"compose"')
    expect(update).toContain('"name":"teacher"')
    await teacher.post(`${base}/first/presence`, { leaving: true })
    expect(await read()).toContain("data: {}")
    await reader.cancel()

    expect((await teacher.post(`${base}/first/presence`, {})).status).toBe(400)
  })
})
