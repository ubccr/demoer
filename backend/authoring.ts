import type { Context, Hono } from "hono"
import { streamSSE } from "hono/streaming"
import { createWakeLatch } from "./sse.js"
import { heartbeat, leave, snapshot, subscribePresence } from "./presence.js"
import { canTeach, isAdmin } from "./auth.js"
import type { AuthUser, AuthSession } from "./auth.js"
import type { PendingSession } from "./types.js"
import { recordEvent } from "./events.js"
import { createRateLimiter } from "./rate-limit.js"
import { logger } from "./debug.js"
import {
  assertValidSlug,
  BadSlugError,
  getContentDir,
  listBuildContext,
  listDiskTutorials,
  parseYamlSafely,
  readConfigFromDisk,
} from "./tutorials.js"
import {
  assetUsage,
  countTutorialsByAuthor,
  createPage,
  deleteAsset,
  deletePage,
  deleteTutorialRow,
  getDbAsset,
  getDbTutorialBySlug,
  getPage,
  getRevisionContent,
  insertAsset,
  listRevisions,
  MAX_REVISIONS_PER_DOC,
  insertPage,
  insertTutorial,
  listDbAssets,
  listDbPages,
  listDbTutorials,
  reorderPages,
  setStatus,
  StaleRevisionError,
  forceUnpublish,
  recordMirrorSuccess,
  updateComposeText,
  updateConfig,
  updatePage,
  type TutorialRow,
} from "./tutorial-store.js"
import { inspectMirror, sha256, writeComposeMirror } from "./compose-mirror.js"
import { lintCompose } from "./compose-lint.js"
import { sniffAssetType, sanitizeAssetName } from "./asset-types.js"
import { importContent } from "./tutorial-import.js"
import { findUserSessionForSlug, countLiveSessionsForSlug } from "./sessions.js"

/**
 * Authoring API.
 *
 * Everything here is behind canTeach. Compose editing carries its own, stricter
 * gate and lives in a later milestone — see ALLOW_COMPOSE_EDITING below.
 */

// Editing a compose file is equivalent to root on the host: nothing validates it,
// so `privileged: true`, a /var/run/docker.sock mount or volumes: ["/:/host"]
// all give the machine away. DESIGN.md assigns the content directory to the
// operator, a role with no equivalent in the RBAC model, so this stays off until
// an operator deliberately turns it on — and even then it is admin-only.
export const COMPOSE_EDITING_ENABLED = process.env.ALLOW_COMPOSE_EDITING === "true"

export const LIMITS = {
  maxPageBytes: 512 * 1024,
  maxComposeBytes: 256 * 1024,
  maxAssetBytes: 2 * 1024 * 1024,
  maxAssetsPerTutorial: 20,
  maxAssetBytesPerTutorial: 20 * 1024 * 1024,
  maxPagesPerTutorial: 200,
  maxTutorialsPerAuthor: Number(process.env.MAX_TUTORIALS_PER_AUTHOR) || 100,
} as const

const MAX_TITLE = 200
const MAX_DESCRIPTION = 2000
const MAX_TAGS = 12
const MAX_TAG_LEN = 32
const DIFFICULTIES = new Set(["", "beginner", "intermediate", "advanced"])
const TAG_RE = /^[a-z0-9][a-z0-9 _-]*$/i

const authoringWriteLimiter = createRateLimiter({ windowMs: 60_000, max: 120 })
const assetUploadLimiter = createRateLimiter({ windowMs: 60_000, max: 20 })
const composeSaveLimiter = createRateLimiter({ windowMs: 60_000, max: 30 })

// Matches the app-wide SSE heartbeat so idle presence streams are not reaped by
// an intermediate proxy.
const PRESENCE_SSE_HEARTBEAT_MS = 25_000

// --- Response shapes ---------------------------------------------------------

export interface AuthoringSummary {
  slug: string
  title: string
  description: string
  difficulty: string
  tags: string[]
  status: "draft" | "published" | "disk"
  pageCount: number
  assetCount: number
  updatedAt: number | null
  mirrorState: string | null
  mirrorError: string | null
  /** Disk-only tutorials are read-only until imported. */
  editable: boolean
}

function summarize(row: TutorialRow): AuthoringSummary {
  let mirrorState: string | null = null
  try {
    mirrorState = inspectMirror(row).state
  } catch {
    // A bad slug or unreadable directory should not break the listing.
    mirrorState = null
  }
  return {
    slug: row.slug,
    title: row.title || row.slug,
    description: row.description,
    difficulty: row.difficulty,
    tags: row.tags ?? [],
    status: row.status,
    pageCount: listDbPages(row.id).length,
    assetCount: listDbAssets(row.id).length,
    updatedAt: row.updatedAt?.getTime() ?? null,
    mirrorState,
    mirrorError: row.composeMirrorError,
    editable: true,
  }
}

// --- Helpers -----------------------------------------------------------------

function conflict(c: Context, doc: string, yourRev: number, current: Record<string, unknown>) {
  // The current document rides along so the conflict UI can offer "keep mine" or
  // "take theirs" without a second round trip.
  return c.json(
    {
      error: "conflict",
      code: "stale_revision",
      doc,
      yourRev,
      currentRev: current.rev,
      current,
    },
    409,
  )
}

async function readJson(c: Context): Promise<Record<string, unknown>> {
  return ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>
}

function requireRow(c: Context): TutorialRow | null {
  const slug = c.req.param("slug") ?? ""
  try {
    assertValidSlug(slug)
  } catch {
    return null
  }
  return getDbTutorialBySlug(slug)
}

function str(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback
}

function validateConfig(body: Record<string, unknown>): { ok: true; value: {
  title: string; description: string; difficulty: string; tags: string[]; primaryService: string
} } | { ok: false; error: string } {
  const title = str(body.title).trim()
  if (title.length < 1 || title.length > MAX_TITLE) {
    return { ok: false, error: `title must be 1–${MAX_TITLE} characters` }
  }
  const description = str(body.description)
  if (description.length > MAX_DESCRIPTION) {
    return { ok: false, error: `description must be at most ${MAX_DESCRIPTION} characters` }
  }
  const difficulty = str(body.difficulty)
  if (!DIFFICULTIES.has(difficulty)) {
    return { ok: false, error: "difficulty must be beginner, intermediate, advanced, or empty" }
  }
  const rawTags = Array.isArray(body.tags) ? body.tags : []
  if (rawTags.length > MAX_TAGS) return { ok: false, error: `at most ${MAX_TAGS} tags` }
  const tags: string[] = []
  for (const t of rawTags) {
    const tag = str(t).trim()
    if (!tag) continue
    if (tag.length > MAX_TAG_LEN || !TAG_RE.test(tag)) {
      return { ok: false, error: `invalid tag: ${JSON.stringify(tag)}` }
    }
    if (!tags.includes(tag)) tags.push(tag)
  }
  // `primary` is not validated against the compose services here: the compose
  // file may be mid-edit, and rejecting a save because of it would be worse than
  // the backend's existing fallback to the first attachable service.
  return { ok: true, value: { title, description, difficulty, tags, primaryService: str(body.primary) } }
}

// --- Registration ------------------------------------------------------------

/**
 * Hono context variables shared by every route in the app. Defined here rather
 * than in index.ts so this module can type its handlers against it; index.ts
 * already imports from here, and putting it in types.ts would close a cycle
 * (types -> auth -> db -> schema -> types).
 */
export type AppVariables = {
  pending: PendingSession
  user: AuthUser | null
  authSession: AuthSession | null
}

type AuthoringApp = Hono<{ Variables: AppVariables }>

export function registerAuthoringRoutes(app: AuthoringApp): void {
  // One guard for every authoring route, rather than repeating it on each
  // handler. Compose writes add their own check on top.
  app.use("/api/authoring/*", async (c, next) => {
    const user = c.get("user")
    if (!user) return c.json({ error: "unauthorized" }, 401)
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403)
    if (c.req.method === "POST" && !authoringWriteLimiter(user.id)) {
      logger.warn({ userId: user.id, path: c.req.path }, "authoring write rate limit hit")
      return c.json({ error: "Too many edits — try again shortly" }, 429)
    }
    await next()
  })

  // --- Library -------------------------------------------------------------

  app.get("/api/authoring/tutorials", (c) => {
    const rows = listDbTutorials(true)
    const claimed = new Set(rows.map((r) => r.slug))
    const items: AuthoringSummary[] = rows.map(summarize)

    // Tutorials that exist only on disk are listed too, marked read-only, with
    // an import action. They are a supported way to publish and must not simply
    // disappear from the author's view.
    for (const t of listDiskTutorials()) {
      if (claimed.has(t.slug)) continue
      items.push({
        ...t,
        status: "disk",
        pageCount: 0,
        assetCount: 0,
        updatedAt: null,
        mirrorState: null,
        mirrorError: null,
        editable: false,
      })
    }
    return c.json({ tutorials: items, contentDir: getContentDir() })
  })

  app.get("/api/authoring/tutorials/:slug", (c) => {
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)
    const mirror = inspectMirror(row)
    return c.json({
      ...summarize(row),
      primary: row.primaryService,
      configRev: row.configRev,
      composeRev: row.composeRev,
      pagesRev: row.pagesRev,
      pages: listDbPages(row.id).map((p, i) => ({
        id: p.id,
        position: i + 1,
        title: p.title,
        bytes: Buffer.byteLength(p.content),
        rev: p.rev,
        updatedAt: p.updatedAt?.getTime() ?? null,
      })),
      assets: listDbAssets(row.id),
      mirror: { state: mirror.state, present: mirror.present, size: mirror.size },
    })
  })

  // --- Create / delete -----------------------------------------------------

  app.post("/api/authoring/tutorials", async (c) => {
    const user = c.get("user")!
    const body = await readJson(c)
    const slug = str(body.slug).trim().toLowerCase()

    try {
      assertValidSlug(slug)
    } catch (err) {
      if (err instanceof BadSlugError) {
        return c.json(
          { error: "Use lowercase letters, digits, hyphens and underscores (max 64)." },
          400,
        )
      }
      throw err
    }

    if (getDbTutorialBySlug(slug)) return c.json({ error: "That name is already taken" }, 409)
    // Also refuse a slug that names an existing content directory: creating one
    // would adopt an operator's build context by surprise.
    if (readConfigFromDisk(slug)) {
      return c.json({ error: "A tutorial with that name already exists on disk" }, 409)
    }
    if (countTutorialsByAuthor(user.id) >= LIMITS.maxTutorialsPerAuthor) {
      return c.json({ error: "You have reached the tutorial limit" }, 429)
    }

    const cfg = validateConfig({ ...body, title: str(body.title) || slug })
    if (!cfg.ok) return c.json({ error: cfg.error }, 400)

    const row = insertTutorial({ slug, ...cfg.value, composeText: STARTER_COMPOSE, authorId: user.id })
    insertPage(row.id, 1, STARTER_PAGE(cfg.value.title))

    // Write the starter compose immediately so content/<slug>/container/ exists
    // from the outset and the tutorial is launchable as soon as it is published.
    const mirror = writeComposeMirror(row)
    recordEvent({ type: "tutorial.create", userId: user.id, slug })
    return c.json({ ...summarize(getDbTutorialBySlug(slug)!), mirror }, 201)
  })

  app.post("/api/authoring/tutorials/:slug/delete", async (c) => {
    const user = c.get("user")!
    if (!isAdmin(user)) return c.json({ error: "forbidden" }, 403)
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)

    const body = await readJson(c)
    if (str(body.confirmSlug) !== row.slug) {
      return c.json({ error: "confirmSlug must match the tutorial name" }, 400)
    }
    if (await findUserSessionForSlug(user.id, row.slug)) {
      return c.json({ error: "Stop your running session for this tutorial first" }, 409)
    }

    deleteTutorialRow(row.id)
    recordEvent({ type: "tutorial.delete", userId: user.id, slug: row.slug })
    // The content directory is deliberately left alone: it may hold a large build
    // context an operator owns, and a recursive delete on an operator path is not
    // worth the blast radius.
    return c.json({ ok: true, contentDirRetained: `${getContentDir()}/${row.slug}` })
  })

  app.post("/api/authoring/tutorials/:slug/import", (c) => {
    const user = c.get("user")!
    const slug = c.req.param("slug") ?? ""
    try {
      assertValidSlug(slug)
    } catch {
      return c.json({ error: "invalid slug" }, 400)
    }
    if (getDbTutorialBySlug(slug)) return c.json({ error: "already imported" }, 409)

    const [result] = importContent({ slug })
    if (!result || result.action === "failed" || result.action === "skipped-invalid") {
      return c.json({ error: result?.note ?? "import failed" }, 400)
    }
    recordEvent({ type: "tutorial.create", userId: user.id, slug, detail: "imported from disk" })
    return c.json({ ok: true, result })
  })

  // --- Config --------------------------------------------------------------

  app.post("/api/authoring/tutorials/:slug/config", async (c) => {
    const user = c.get("user")!
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)

    const body = await readJson(c)
    const rev = Number(body.rev)
    if (!Number.isInteger(rev)) return c.json({ error: "rev is required" }, 400)

    const cfg = validateConfig(body)
    if (!cfg.ok) return c.json({ error: cfg.error }, 400)

    const next = updateConfig(row.id, rev, cfg.value, user.id)
    if (next === null) {
      const cur = getDbTutorialBySlug(row.slug)!
      return conflict(c, "config", rev, {
        rev: cur.configRev,
        title: cur.title,
        description: cur.description,
        difficulty: cur.difficulty,
        tags: cur.tags,
        primary: cur.primaryService,
        updatedAt: cur.updatedAt?.getTime() ?? null,
      })
    }
    recordEvent({ type: "tutorial.update", userId: user.id, slug: row.slug })
    return c.json({ rev: next })
  })

  app.post("/api/authoring/tutorials/:slug/publish", async (c) => {
    const user = c.get("user")!
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)

    const body = await readJson(c)
    const rev = Number(body.rev)
    if (!Number.isInteger(rev)) return c.json({ error: "rev is required" }, 400)
    if (typeof body.published !== "boolean") {
      return c.json({ error: "published must be a boolean" }, 400)
    }

    if (body.published) {
      // Publishing a tutorial whose compose is not on disk would put learners in
      // front of containers built from the wrong definition.
      if (row.composeMirrorError) {
        return c.json(
          { error: `Cannot publish: the compose file could not be written to disk (${row.composeMirrorError})` },
          422,
        )
      }
      const mirror = inspectMirror(row)
      if (mirror.state !== "in-sync") {
        const why: Record<string, string> = {
          missing: "the compose file is missing from the content directory",
          stale: "the compose file on disk is older than the saved version",
          drift: "the compose file on disk was changed outside the app",
        }
        return c.json(
          { error: `Cannot publish: ${why[mirror.state] ?? "the compose file is out of sync"}. Save the compose file first.` },
          422,
        )
      }
      if (listDbPages(row.id).length === 0) {
        return c.json({ error: "Cannot publish a tutorial with no pages" }, 422)
      }

      // The compose gate. A warning stops nothing on the save or launch paths,
      // so an author can work on, and test, a tutorial that is not finished
      // yet. Publication is where it has to be clean, because that is the point
      // where the file starts running for people who did not write it.
      //
      // Errors are included even though a save already blocks them: an admin
      // may have acknowledged one, and an acknowledgement is permission to keep
      // working, not permission to ship.
      const parsed = parseYamlSafely<unknown>(row.composeText, { slug: row.slug })
      const lint =
        parsed === null && row.composeText.trim()
          ? [{ id: "invalid-yaml", severity: "error" as const, path: "", message: "The compose file is not valid YAML." }]
          : lintCompose(parsed ?? {}, { primaryService: row.primaryService })
      const unresolved = lint.filter((f) => f.severity !== "info")
      if (unresolved.length > 0) {
        const errors = unresolved.filter((f) => f.severity === "error").length
        const warnings = unresolved.length - errors
        const parts = [
          errors > 0 ? `${errors} error${errors === 1 ? "" : "s"}` : null,
          warnings > 0 ? `${warnings} warning${warnings === 1 ? "" : "s"}` : null,
        ].filter(Boolean)
        return c.json(
          {
            error: `Cannot publish: the compose file has ${parts.join(" and ")}. Fix them in the Compose tab first.`,
            code: "lint_unresolved",
            lint: unresolved,
          },
          422,
        )
      }
    }

    const next = setStatus(row.id, rev, body.published ? "published" : "draft", user.id)
    if (next === null) {
      const cur = getDbTutorialBySlug(row.slug)!
      return conflict(c, "config", rev, { rev: cur.configRev, status: cur.status })
    }
    recordEvent({
      type: body.published ? "tutorial.publish" : "tutorial.unpublish",
      userId: user.id,
      slug: row.slug,
    })
    return c.json({ status: body.published ? "published" : "draft", rev: next })
  })

  // --- Pages ---------------------------------------------------------------

  app.get("/api/authoring/tutorials/:slug/pages/:pageId", (c) => {
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)
    const page = getPage(c.req.param("pageId"))
    if (!page || page.tutorialId !== row.id) return c.json({ error: "not found" }, 404)
    return c.json({
      id: page.id,
      position: page.position,
      title: page.title,
      content: page.content,
      rev: page.rev,
      updatedAt: page.updatedAt?.getTime() ?? null,
    })
  })

  app.post("/api/authoring/tutorials/:slug/pages", async (c) => {
    const user = c.get("user")!
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)

    const body = await readJson(c)
    const pagesRev = Number(body.pagesRev)
    if (!Number.isInteger(pagesRev)) return c.json({ error: "pagesRev is required" }, 400)
    if (listDbPages(row.id).length >= LIMITS.maxPagesPerTutorial) {
      return c.json({ error: `A tutorial may have at most ${LIMITS.maxPagesPerTutorial} pages` }, 400)
    }
    const content = str(body.content)
    if (Buffer.byteLength(content) > LIMITS.maxPageBytes) return c.json({ error: "page too large" }, 413)

    try {
      const { page, pagesRev: next } = createPage(row.id, pagesRev, {
        afterPageId: typeof body.afterPageId === "string" ? body.afterPageId : undefined,
        title: str(body.title),
        content,
      })
      recordEvent({ type: "tutorial.update", userId: user.id, slug: row.slug, detail: "page added" })
      return c.json({ page: { id: page.id, position: page.position, title: page.title, rev: page.rev }, pagesRev: next }, 201)
    } catch (err) {
      return handleStructuralError(c, err, row)
    }
  })

  // --- Compose -------------------------------------------------------------
  //
  // Reading is canTeach. Writing is canTeach AND the operator having turned
  // ALLOW_COMPOSE_EDITING on. An unvalidated compose file is equivalent to root
  // on the host, and the lint below narrows that without removing it — a
  // determined author can still write something dangerous the rules miss.
  //
  // What separates a teacher from an admin is not the save, it is the override.
  // A lint *error* is a rule nobody should need to break — privileged, a docker
  // socket, a host namespace, a fixed host port — so it blocks the save, and
  // only an admin may acknowledge one and save anyway. A *warning* blocks
  // nothing here: an author has to be able to save and launch work in progress.
  // It is publication that requires a clean file (see the status route), which
  // puts the gate where learners actually arrive.
  //
  // adopt-disk stays admin-only. It takes a file written outside the app and
  // makes it the saved version without linting it at all, which is a different
  // act from editing.

  app.get("/api/authoring/tutorials/:slug/compose", (c) => {
    const user = c.get("user")!
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)

    const mirror = inspectMirror(row)
    const parsed = parseYamlSafely<unknown>(row.composeText, { slug: row.slug })
    const lint = parsed === null && row.composeText.trim()
      ? [{ id: "invalid-yaml", severity: "error" as const, path: "", message: "The compose file is not valid YAML." }]
      : lintCompose(parsed ?? {}, { primaryService: row.primaryService })

    return c.json({
      text: row.composeText,
      rev: row.composeRev,
      // The client re-runs these same rules as the author types, and two of them
      // (no-attachable-service, primary-not-attachable) need to know which
      // service the settings name as primary.
      primaryService: row.primaryService,
      editable: canTeach(user) && COMPOSE_EDITING_ENABLED,
      // Whether this caller may save past a lint error. The server checks it
      // again on save; this only decides whether the UI offers the button.
      canOverrideLint: isAdmin(user) && COMPOSE_EDITING_ENABLED,
      composeEditingEnabled: COMPOSE_EDITING_ENABLED,
      lint,
      disk: {
        state: mirror.state,
        present: mirror.present,
        size: mirror.size,
        mtime: mirror.mtime,
        // Only sent when it differs, so the UI can offer "adopt the disk copy".
        diskText: mirror.diskText,
      },
      mirrorError: row.composeMirrorError,
      // The build context is not editable here, but an author needs to see it —
      // otherwise a ${VAR} from container/.env looks undefined.
      buildContext: listBuildContext(row.slug),
      liveSessions: countLiveSessionsForSlug(row.slug),
    })
  })

  app.post("/api/authoring/tutorials/:slug/compose", async (c) => {
    const user = c.get("user")!
    // Checked here, independently of the capability the client was given.
    if (!COMPOSE_EDITING_ENABLED) {
      return c.json({ error: "Editing compose files is disabled on this server" }, 403)
    }
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403)
    if (!composeSaveLimiter(user.id)) {
      return c.json({ error: "Too many saves — try again shortly" }, 429)
    }

    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)

    const body = await readJson(c)
    const rev = Number(body.rev)
    if (!Number.isInteger(rev)) return c.json({ error: "rev is required" }, 400)
    if (typeof body.text !== "string") return c.json({ error: "text is required" }, 400)
    if (Buffer.byteLength(body.text) > LIMITS.maxComposeBytes) {
      return c.json({ error: "The compose file is too large" }, 413)
    }

    // parseYamlSafely also enforces the byte, alias and node-count ceilings that
    // stop a YAML bomb from pinning the process.
    const parsed = parseYamlSafely<unknown>(body.text, { slug: row.slug, source: "save" })
    if (parsed === null) {
      return c.json({ error: "That is not valid YAML, or it is too large to parse safely" }, 400)
    }

    const lint = lintCompose(parsed, { primaryService: row.primaryService })
    // Only an admin may wave an error through. A teacher sending the same
    // acknowledge list gets no benefit from it — the client hides the button,
    // and this is what makes hiding it more than decoration.
    const mayOverride = isAdmin(user)
    const acknowledged = new Set(
      mayOverride && Array.isArray(body.acknowledge)
        ? body.acknowledge.filter((x) => typeof x === "string")
        : [],
    )
    const blocking = lint.filter((f) => f.severity === "error" && !acknowledged.has(f.id))
    if (blocking.length > 0) {
      return c.json(
        { error: "unsafe_compose", code: "lint_errors", lint, blocking, canOverride: mayOverride },
        422,
      )
    }

    // The editor sends the file whether or not it was typed in, because the
    // checks above only run on a save and an author has to be able to ask for
    // them. Text that already matches gets no new revision and no history entry
    // — five identical versions would push the real ones out — and it cannot
    // lose a revision race either, there being nothing to overwrite. The disk
    // copy is still rewritten below: pressing Save is what the drift warning
    // tells the author to do.
    const unchanged = body.text === row.composeText
    const nextRev = unchanged ? row.composeRev : updateComposeText(row.id, rev, body.text, user.id)
    if (nextRev === null) {
      const cur = getDbTutorialBySlug(row.slug)!
      return conflict(c, "compose", rev, { rev: cur.composeRev, text: cur.composeText })
    }

    // Write through to disk. The DB save has already succeeded, so a failure
    // here is reported rather than rolled back — losing the author's work would
    // be the worse outcome — but it does block publishing.
    const updated = getDbTutorialBySlug(row.slug)!
    const mirror = writeComposeMirror(updated)
    if (!mirror.ok && updated.status === "published") {
      forceUnpublish(updated.id)
    }

    recordEvent({
      type: "compose.save",
      userId: user.id,
      slug: row.slug,
      detail: sha256(body.text).slice(0, 12),
    })
    if (acknowledged.size > 0) {
      logger.warn(
        { slug: row.slug, userId: user.id, acknowledged: [...acknowledged] },
        "compose saved with acknowledged lint errors",
      )
    }

    return c.json({
      rev: nextRev,
      lint,
      mirror: { ok: mirror.ok, error: mirror.error },
      unpublished: !mirror.ok && updated.status === "published",
      liveSessions: countLiveSessionsForSlug(row.slug),
    })
  })

  // Replace the editor's text with whatever is on disk, for when someone edited
  // the file outside the app and that version is the one to keep.
  app.post("/api/authoring/tutorials/:slug/compose/adopt-disk", async (c) => {
    const user = c.get("user")!
    if (!COMPOSE_EDITING_ENABLED || !isAdmin(user)) return c.json({ error: "forbidden" }, 403)
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)

    const mirror = inspectMirror(row)
    if (mirror.diskText === undefined) {
      return c.json({ error: "The file on disk already matches this version" }, 400)
    }
    const body = await readJson(c)
    const rev = Number(body.rev)
    if (!Number.isInteger(rev)) return c.json({ error: "rev is required" }, 400)

    const nextRev = updateComposeText(row.id, rev, mirror.diskText, user.id)
    if (nextRev === null) {
      const cur = getDbTutorialBySlug(row.slug)!
      return conflict(c, "compose", rev, { rev: cur.composeRev, text: cur.composeText })
    }
    recordMirrorSuccess(row.id, sha256(mirror.diskText))
    recordEvent({ type: "compose.save", userId: user.id, slug: row.slug, detail: "adopted disk copy" })
    return c.json({ rev: nextRev, text: mirror.diskText })
  })

  // --- History -------------------------------------------------------------
  //
  // Read access matches the document being listed: everything under authoring
  // is canTeach, and compose is canTeach to read. Editing rights do not come
  // into it — the History tab shows what happened, it does not change anything.

  app.get("/api/authoring/tutorials/:slug/history", (c) => {
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)

    const kind = c.req.query("doc") === "compose" ? "compose" : "page"
    const pageId = kind === "compose" ? null : (c.req.query("pageId") ?? "")
    if (kind === "page") {
      // Without this a caller could read any page's history through any
      // tutorial's URL, which is the only authorization this route owns.
      const page = pageId ? getPage(pageId) : null
      if (!page || page.tutorialId !== row.id) return c.json({ error: "not found" }, 404)
    }

    return c.json({
      kept: MAX_REVISIONS_PER_DOC,
      revisions: listRevisions(row.id, kind, pageId),
    })
  })

  app.get("/api/authoring/tutorials/:slug/history/:revisionId", (c) => {
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)
    // Scoped to this tutorial, so a revision id belonging to another one reads
    // as missing rather than as somebody else's text.
    const content = getRevisionContent(row.id, c.req.param("revisionId"))
    if (content === null) return c.json({ error: "not found" }, 404)
    return c.json({ content })
  })

  // --- Presence ------------------------------------------------------------
  //
  // One stream per tutorial, carrying every document in it. Browsers cap around
  // six connections per origin and the sidebar already holds one open, so a
  // stream per page would exhaust the budget quickly.
  //
  // SSE rather than a WebSocket on purpose: the WS path goes through the
  // hand-rolled upgrade router in index.ts, which multiplexes against the host
  // proxy. That is not worth touching to deliver one small object every 15s.

  app.get("/api/authoring/tutorials/:slug/presence/events", (c) => {
    const slug = c.req.param("slug") ?? ""
    try {
      assertValidSlug(slug)
    } catch {
      return c.json({ error: "invalid slug" }, 400)
    }

    return streamSSE(c, async (stream) => {
      const latch = createWakeLatch()
      let dirty = true // send the current state immediately on connect
      const unsubscribe = subscribePresence((changed) => {
        if (changed !== slug) return
        dirty = true
        latch.signal()
      })
      stream.onAbort(() => {
        unsubscribe()
        latch.signal()
      })

      try {
        while (!stream.aborted) {
          if (dirty) {
            dirty = false
            await stream.writeSSE({ event: "presence", data: JSON.stringify(snapshot(slug)) })
            continue
          }
          await latch.wait(PRESENCE_SSE_HEARTBEAT_MS)
          if (stream.aborted) break
          if (!dirty) await stream.writeSSE({ event: "ping", data: "" })
        }
      } finally {
        unsubscribe()
      }
    })
  })

  app.post("/api/authoring/tutorials/:slug/presence", async (c) => {
    const user = c.get("user")!
    const slug = c.req.param("slug") ?? ""
    try {
      assertValidSlug(slug)
    } catch {
      return c.json({ error: "invalid slug" }, 400)
    }
    const body = await readJson(c)
    if (body.leaving === true) {
      leave(slug, user.id)
      return c.json({ ok: true })
    }
    const doc = str(body.doc)
    if (!doc) return c.json({ error: "doc is required" }, 400)
    heartbeat(slug, user.id, user.name ?? "Someone", doc)
    return c.json({ ok: true })
  })

  // --- Assets --------------------------------------------------------------

  app.post("/api/authoring/tutorials/:slug/assets", async (c) => {
    const user = c.get("user")!
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)
    if (!assetUploadLimiter(user.id)) {
      return c.json({ error: "Too many uploads — try again shortly" }, 429)
    }

    // Reject on the declared length before parseBody buffers the whole request
    // into memory. A chunked upload carries no Content-Length, so the parsed
    // size is checked again below.
    const declared = Number(c.req.header("content-length") ?? 0)
    if (declared > LIMITS.maxAssetBytes + 8192) {
      return c.json({ error: "That image is too large" }, 413)
    }

    const usage = assetUsage(row.id)
    if (usage.count >= LIMITS.maxAssetsPerTutorial) {
      return c.json({ error: `A tutorial may have at most ${LIMITS.maxAssetsPerTutorial} images` }, 507)
    }

    const form = await c.req.parseBody().catch(() => null)
    const file = form?.file
    if (!(file instanceof File)) return c.json({ error: "no file was uploaded" }, 400)

    const data = Buffer.from(await file.arrayBuffer())
    if (data.byteLength > LIMITS.maxAssetBytes) {
      return c.json({ error: "That image is too large" }, 413)
    }
    if (usage.bytes + data.byteLength > LIMITS.maxAssetBytesPerTutorial) {
      return c.json({ error: "This tutorial has no room left for more images" }, 507)
    }

    // The type comes from the bytes, never from the upload's Content-Type or its
    // extension — both are caller-controlled, and this value is echoed back in a
    // response header from our own origin.
    const contentType = sniffAssetType(data)
    if (!contentType) {
      return c.json({ error: "Only PNG, JPEG, GIF and WebP images are supported" }, 415)
    }

    const requested = typeof form?.name === "string" && form.name ? form.name : file.name
    const name = sanitizeAssetName(requested)
    if (!name) return c.json({ error: "That filename cannot be used" }, 400)

    const existing = getDbAsset(row.id, name)
    if (existing) {
      if (c.req.query("replace") !== "true") {
        return c.json({ error: `An image named "${name}" already exists` }, 409)
      }
      deleteAsset(existing.id)
    }

    const asset = insertAsset({
      tutorialId: row.id,
      name,
      contentType,
      data,
      sha256: sha256(data),
      uploadedBy: user.id,
    })
    recordEvent({ type: "asset.upload", userId: user.id, slug: row.slug, detail: name })
    return c.json({ asset }, 201)
  })

  app.post("/api/authoring/tutorials/:slug/assets/:assetId/delete", async (c) => {
    const user = c.get("user")!
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)

    const asset = listDbAssets(row.id).find((a) => a.id === c.req.param("assetId"))
    if (!asset) return c.json({ error: "not found" }, 404)

    // Deleting an image that pages still reference turns them into broken
    // markdown, so name the pages and make the caller confirm.
    const referencedBy = listDbPages(row.id)
      .filter((p) => p.content.includes(asset.name))
      .map((p) => p.id)
    const body = await readJson(c)
    if (referencedBy.length > 0 && body.force !== true) {
      return c.json(
        { error: "still_referenced", referencedBy, name: asset.name },
        409,
      )
    }

    deleteAsset(asset.id)
    recordEvent({ type: "asset.delete", userId: user.id, slug: row.slug, detail: asset.name })
    return c.json({ ok: true, referencedBy })
  })

  // Registered before /pages/:pageId — otherwise this literal path is captured
  // by the parameter route as pageId="reorder" and 404s.
  app.post("/api/authoring/tutorials/:slug/pages/reorder", async (c) => {
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)

    const body = await readJson(c)
    const pagesRev = Number(body.pagesRev)
    if (!Number.isInteger(pagesRev)) return c.json({ error: "pagesRev is required" }, 400)
    if (!Array.isArray(body.order) || body.order.some((x) => typeof x !== "string")) {
      return c.json({ error: "order must be an array of page ids" }, 400)
    }

    try {
      return c.json({ pagesRev: reorderPages(row.id, pagesRev, body.order as string[]) })
    } catch (err) {
      return handleStructuralError(c, err, row)
    }
  })

  app.post("/api/authoring/tutorials/:slug/pages/:pageId", async (c) => {
    const user = c.get("user")!
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)
    const page = getPage(c.req.param("pageId"))
    if (!page || page.tutorialId !== row.id) return c.json({ error: "not found" }, 404)

    const body = await readJson(c)
    const rev = Number(body.rev)
    if (!Number.isInteger(rev)) return c.json({ error: "rev is required" }, 400)
    if (typeof body.content !== "string") return c.json({ error: "content is required" }, 400)
    if (Buffer.byteLength(body.content) > LIMITS.maxPageBytes) {
      return c.json({ error: "page too large" }, 413)
    }

    const next = updatePage(
      page.id,
      rev,
      { content: body.content, title: typeof body.title === "string" ? body.title : undefined },
      user.id,
    )
    if (next === null) {
      const cur = getPage(page.id)!
      return conflict(c, `page:${page.id}`, rev, {
        rev: cur.rev,
        content: cur.content,
        title: cur.title,
        updatedAt: cur.updatedAt?.getTime() ?? null,
      })
    }
    return c.json({ rev: next })
  })

  app.post("/api/authoring/tutorials/:slug/pages/:pageId/delete", async (c) => {
    const user = c.get("user")!
    const row = requireRow(c)
    if (!row) return c.json({ error: "not found" }, 404)

    const body = await readJson(c)
    const pagesRev = Number(body.pagesRev)
    if (!Number.isInteger(pagesRev)) return c.json({ error: "pagesRev is required" }, 400)

    try {
      const next = deletePage(row.id, pagesRev, c.req.param("pageId"))
      recordEvent({ type: "tutorial.update", userId: user.id, slug: row.slug, detail: "page deleted" })
      return c.json({ pagesRev: next })
    } catch (err) {
      return handleStructuralError(c, err, row)
    }
  })

}

function handleStructuralError(c: Context, err: unknown, row: TutorialRow) {
  if (err instanceof StaleRevisionError) {
    const cur = getDbTutorialBySlug(row.slug)!
    return conflict(c, "pages", err.yourRev, {
      rev: cur.pagesRev,
      pages: listDbPages(cur.id).map((p, i) => ({ id: p.id, position: i + 1, title: p.title })),
    })
  }
  const message = (err as Error).message
  if (/not found/.test(message)) return c.json({ error: message }, 404)
  if (/at least one page|every page exactly once|unknown page/.test(message)) {
    return c.json({ error: message }, 400)
  }
  logger.error({ err, slug: row.slug }, "authoring structural operation failed")
  return c.json({ error: "operation failed" }, 500)
}

const STARTER_COMPOSE = `services:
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
    labels:
      demoer.shell: /bin/sh
`

const STARTER_PAGE = (title: string) => `# ${title}

Write the first page here. Learners see this beside a live terminal.

\`\`\`sh
echo "hello"
\`\`\`
`
