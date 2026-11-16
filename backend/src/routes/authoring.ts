import { Hono } from "hono"
import { createMiddleware } from "hono/factory"
import { HTTPException } from "hono/http-exception"
import { z } from "zod"
import { sseStream } from "../http/sse.js"
import { json } from "../http/guards.js"
import { heartbeat, leave, presenceEvents, snapshot } from "../tutorials/presence.js"
import { canTeach, isAdmin } from "../../../shared/roles.js"
import type { AuthUser } from "../auth.js"
import type { App, AppVariables } from "../http/context.js"
import { recordEvent } from "../events.js"
import { createRateLimiter } from "../http/rate-limit.js"
import { logger } from "../debug.js"
import {
  getContentDir,
  isValidSlug,
  listBuildContext,
  listDiskTutorials,
  parseYamlSafely,
  readConfigFromDisk,
} from "../tutorials/tutorials.js"
import {
  assetUsage,
  countDbPages,
  countTutorialsByAuthor,
  createPage,
  deleteAsset,
  deletePage,
  deleteTutorialRow,
  getDbAsset,
  getDbTutorial,
  getDbTutorialBySlug,
  getPage,
  getRevisionContent,
  insertAsset,
  insertPage,
  insertTutorial,
  InvalidOperationError,
  listDbAssets,
  listDbPages,
  listDbTutorials,
  listRevisions,
  MAX_REVISIONS_PER_DOC,
  NotFoundError,
  reorderPages,
  setStatus,
  StaleRevisionError,
  updateComposeText,
  updateConfig,
  updatePage,
  type TutorialPageRow,
  type TutorialRow,
} from "../tutorials/tutorial-store.js"
import { lintCompose, type LintFinding } from "../../../shared/compose-lint.js"
import { sniffAssetType, sanitizeAssetName } from "../tutorials/asset-types.js"
import { importContent } from "../tutorials/tutorial-import.js"
import { findUserSessionForSlug, countLiveSessionsForSlug } from "../sessions/sessions.js"

// Off by default: editing a compose file is equivalent to root on the host, and the lint narrows that without removing it.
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

const authoringWriteLimiter = createRateLimiter({ windowMs: 60_000, max: 120 })
const assetUploadLimiter = createRateLimiter({ windowMs: 60_000, max: 20 })
const composeSaveLimiter = createRateLimiter({ windowMs: 60_000, max: 30 })

const rev = z.number().int()
const text = (maxBytes: number, what: string) =>
  z.string().refine((s) => Buffer.byteLength(s) <= maxBytes, `${what} is too large`)

const configFields = {
  title: z.string().trim().min(1, "must be 1–200 characters").max(200, "must be 1–200 characters"),
  description: z.string().max(2000, "must be at most 2000 characters").default(""),
  difficulty: z.enum(["", "beginner", "intermediate", "advanced"]).default(""),
  tags: z
    .array(z.string().trim().max(32).regex(/^[a-z0-9][a-z0-9 _-]*$/i, "letters, digits, spaces, hyphens and underscores only"))
    .max(12, "at most 12 tags")
    .default([])
    .transform((tags) => [...new Set(tags)]),
  // Not checked against the compose services: the compose file may be mid-edit, and a launch falls back to the first service with a terminal.
  primary: z.string().default(""),
}
const configSchema = z.object({ rev, ...configFields })
const createSchema = z.object({ slug: z.string(), ...configFields, title: z.string().default("") })

type Config = z.infer<typeof configSchema>
const toConfigUpdate = ({ title, description, difficulty, tags, primary }: Omit<Config, "rev">) => ({
  title,
  description,
  difficulty,
  tags,
  primaryService: primary,
})

function summarize(row: TutorialRow) {
  return {
    slug: row.slug,
    title: row.title || row.slug,
    description: row.description,
    difficulty: row.difficulty,
    tags: row.tags ?? [],
    status: row.status as "draft" | "published" | "disk",
    pageCount: countDbPages(row.id),
    assetCount: assetUsage(row.id).count,
    updatedAt: row.updatedAt?.getTime() ?? null,
    /** Disk-only tutorials are read-only until imported. */
    editable: true,
  }
}

function lintComposeText(row: TutorialRow, composeText = row.composeText): LintFinding[] {
  const parsed = parseYamlSafely<unknown>(composeText, { slug: row.slug })
  if (parsed === null && composeText.trim()) {
    return [{ id: "invalid-yaml", severity: "error", path: "", message: "The compose file is not valid YAML." }]
  }
  return lintCompose(parsed ?? {}, { primaryService: row.primaryService })
}

const pageOutline = (row: TutorialRow) =>
  listDbPages(row.id).map((p, i) => ({ id: p.id, position: i + 1, title: p.title, bytes: Buffer.byteLength(p.content), rev: p.rev, updatedAt: p.updatedAt?.getTime() ?? null }))

// The current document rides along with a 409 so the conflict UI can offer "keep mine" or "take theirs" without a second round trip.
function conflictBody(err: StaleRevisionError) {
  const row = getDbTutorial(err.tutorialId)
  const page = err.pageId ? getPage(err.pageId) : null
  let current: Record<string, unknown> & { rev: number }
  if (err.doc === "page" && page) {
    current = { rev: page.rev, content: page.content, title: page.title, updatedAt: page.updatedAt?.getTime() ?? null }
  } else if (!row) {
    throw new NotFoundError("tutorial not found")
  } else if (err.doc === "compose") {
    current = { rev: row.composeRev, text: row.composeText }
  } else if (err.doc === "pages") {
    current = { rev: row.pagesRev, pages: pageOutline(row).map(({ id, position, title }) => ({ id, position, title })) }
  } else {
    current = {
      rev: row.configRev,
      title: row.title,
      description: row.description,
      difficulty: row.difficulty,
      tags: row.tags,
      primary: row.primaryService,
      status: row.status,
      updatedAt: row.updatedAt?.getTime() ?? null,
    }
  }
  return {
    error: "conflict",
    code: "stale_revision",
    doc: err.pageId ? `page:${err.pageId}` : err.doc,
    yourRev: err.yourRev,
    currentRev: current.rev,
    current,
  }
}

type Env = { Variables: AppVariables & { user: AuthUser } }

/** Loads the tutorial row named by `:slug`. */
const withTutorial = createMiddleware<{ Variables: { tutorial: TutorialRow } }>(async (c, next) => {
  const slug = c.req.param("slug")
  const row = isValidSlug(slug) ? getDbTutorialBySlug(slug) : null
  if (!row) return c.json({ error: "not found" }, 404)
  c.set("tutorial", row)
  await next()
})

/** After withTutorial: loads the page named by `:pageId`, which must belong to that tutorial. */
const withPage = createMiddleware<{ Variables: { tutorial: TutorialRow; page: TutorialPageRow } }>(async (c, next) => {
  const page = getPage(c.req.param("pageId") ?? "")
  // Without the ownership check a caller could reach any page through any tutorial's URL.
  if (!page || page.tutorialId !== c.get("tutorial").id) return c.json({ error: "not found" }, 404)
  c.set("page", page)
  await next()
})

const authoring = new Hono<Env>()

// One guard for every authoring route. Compose writes add their own check.
authoring.use("*", async (c, next) => {
  const user = c.get("user")
  if (!user) return c.json({ error: "unauthorized" }, 401)
  if (!canTeach(user)) return c.json({ error: "forbidden" }, 403)
  if (c.req.method === "POST" && !authoringWriteLimiter(user.id)) {
    logger.warn({ userId: user.id, path: c.req.path }, "authoring write rate limit hit")
    return c.json({ error: "Too many edits — try again shortly" }, 429)
  }
  await next()
})

authoring.onError((err, c) => {
  if (err instanceof StaleRevisionError) return c.json(conflictBody(err), 409)
  if (err instanceof NotFoundError) return c.json({ error: err.message }, 404)
  if (err instanceof InvalidOperationError) return c.json({ error: err.message }, 400)
  if (err instanceof HTTPException) return err.getResponse()
  logger.error({ err, path: c.req.path }, "authoring request failed")
  return c.json({ error: "operation failed" }, 500)
})

authoring.get("/tutorials", (c) => {
  const rows = listDbTutorials(true)
  const claimed = new Set(rows.map((r) => r.slug))
  // Disk-only tutorials are listed read-only with an import action.
  const diskOnly = listDiskTutorials()
    .filter((t) => !claimed.has(t.slug))
    .map((t) => ({ ...t, status: "disk" as const, pageCount: 0, assetCount: 0, updatedAt: null, editable: false }))
  return c.json({ tutorials: [...rows.map(summarize), ...diskOnly], contentDir: getContentDir() })
})

authoring.post("/tutorials", json(createSchema), (c) => {
  const user = c.get("user")
  const body = c.req.valid("json")
  const slug = body.slug.trim().toLowerCase()

  if (!isValidSlug(slug)) {
    return c.json({ error: "Use lowercase letters, digits, hyphens and underscores (max 64)." }, 400)
  }
  if (getDbTutorialBySlug(slug)) return c.json({ error: "That name is already taken" }, 409)
  // Also refuse a slug that names an existing content directory: creating one would adopt an operator's build context by surprise.
  if (readConfigFromDisk(slug)) {
    return c.json({ error: "A tutorial with that name already exists on disk" }, 409)
  }
  if (countTutorialsByAuthor(user.id) >= LIMITS.maxTutorialsPerAuthor) {
    return c.json({ error: "You have reached the tutorial limit" }, 409)
  }

  const config = toConfigUpdate({ ...body, title: body.title.trim() || slug })
  const row = insertTutorial({ slug, ...config, composeText: STARTER_COMPOSE, authorId: user.id })
  insertPage(row.id, 1, STARTER_PAGE(config.title))
  recordEvent({ type: "tutorial.create", userId: user.id, slug })
  return c.json(summarize(row), 201)
})

authoring.get("/tutorials/:slug", withTutorial, (c) => {
  const row = c.get("tutorial")
  return c.json({
    ...summarize(row),
    primary: row.primaryService,
    configRev: row.configRev,
    composeRev: row.composeRev,
    pagesRev: row.pagesRev,
    pages: pageOutline(row),
    assets: listDbAssets(row.id),
  })
})

authoring.post(
  "/tutorials/:slug/delete",
  withTutorial,
  json(z.object({ confirmSlug: z.string() })),
  async (c) => {
    const user = c.get("user")
    const row = c.get("tutorial")
    if (!isAdmin(user)) return c.json({ error: "forbidden" }, 403)
    if (c.req.valid("json").confirmSlug !== row.slug) {
      return c.json({ error: "confirmSlug must match the tutorial name" }, 400)
    }
    if (await findUserSessionForSlug(user.id, row.slug)) {
      return c.json({ error: "Stop your running session for this tutorial first" }, 409)
    }

    deleteTutorialRow(row.id)
    recordEvent({ type: "tutorial.delete", userId: user.id, slug: row.slug })
    // The content directory is left alone on purpose: it may hold a build context an operator owns.
    return c.json({ ok: true, contentDirRetained: `${getContentDir()}/${row.slug}` })
  },
)

authoring.post("/tutorials/:slug/import", (c) => {
  const slug = c.req.param("slug")
  if (!isValidSlug(slug)) return c.json({ error: "invalid slug" }, 400)
  if (getDbTutorialBySlug(slug)) return c.json({ error: "already imported" }, 409)

  const [result] = importContent({ slug })
  if (!result || result.action === "failed" || result.action === "skipped-invalid") {
    return c.json({ error: result?.note ?? "import failed" }, 400)
  }
  recordEvent({ type: "tutorial.create", userId: c.get("user").id, slug, detail: "imported from disk" })
  return c.json({ ok: true, result })
})

authoring.post("/tutorials/:slug/config", withTutorial, json(configSchema), (c) => {
  const row = c.get("tutorial")
  const { rev, ...config } = c.req.valid("json")
  const next = updateConfig(row.id, rev, toConfigUpdate(config), c.get("user").id)
  recordEvent({ type: "tutorial.update", userId: c.get("user").id, slug: row.slug })
  return c.json({ rev: next })
})

authoring.post(
  "/tutorials/:slug/publish",
  withTutorial,
  json(z.object({ rev, published: z.boolean() })),
  (c) => {
    const user = c.get("user")
    const row = c.get("tutorial")
    const { rev, published } = c.req.valid("json")

    if (published) {
      if (countDbPages(row.id) === 0) {
        return c.json({ error: "Cannot publish a tutorial with no pages" }, 422)
      }
      // Publishing needs a clean lint; saving and launching do not, so authors can test unfinished work. Errors count too: an admin's acknowledgement is permission to keep working, not to ship.
      const unresolved = lintComposeText(row).filter((f) => f.severity !== "info")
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

    const status = published ? "published" : "draft"
    const next = setStatus(row.id, rev, status, user.id)
    recordEvent({ type: published ? "tutorial.publish" : "tutorial.unpublish", userId: user.id, slug: row.slug })
    return c.json({ status, rev: next })
  },
)

// Reading the compose file is canTeach; writing also needs ALLOW_COMPOSE_EDITING. A lint error blocks the save unless an admin acknowledges it; a warning blocks only publication.

authoring.get("/tutorials/:slug/compose", withTutorial, (c) => {
  const user = c.get("user")
  const row = c.get("tutorial")
  return c.json({
    text: row.composeText,
    rev: row.composeRev,
    // Two client-side rules (no-attachable-service, primary-not-attachable) need the primary service.
    primaryService: row.primaryService,
    editable: COMPOSE_EDITING_ENABLED,
    // The server checks this again on save; here it only decides whether the UI offers the button.
    canOverrideLint: isAdmin(user) && COMPOSE_EDITING_ENABLED,
    composeEditingEnabled: COMPOSE_EDITING_ENABLED,
    lint: lintComposeText(row),
    // Listed so a ${VAR} from container/.env does not look undefined to the author.
    buildContext: listBuildContext(row.slug),
    liveSessions: countLiveSessionsForSlug(row.slug),
  })
})

authoring.post(
  "/tutorials/:slug/compose",
  withTutorial,
  json(
    z.object({
      rev,
      text: text(LIMITS.maxComposeBytes, "The compose file"),
      acknowledge: z.array(z.string()).default([]),
    }),
  ),
  (c) => {
    const user = c.get("user")
    const row = c.get("tutorial")
    const body = c.req.valid("json")
    // Checked here, independently of the capability the client was given.
    if (!COMPOSE_EDITING_ENABLED) {
      return c.json({ error: "Editing compose files is disabled on this server" }, 403)
    }
    if (!composeSaveLimiter(user.id)) {
      return c.json({ error: "Too many saves — try again shortly" }, 429)
    }

    const lint = lintComposeText(row, body.text)
    // Refused outright: unlike a rule finding, unparseable text is not something an admin can acknowledge.
    if (lint.some((f) => f.id === "invalid-yaml")) {
      return c.json({ error: "That is not valid YAML, or it is too large to parse safely" }, 400)
    }
    // Checked server-side: hiding the button in the client is not enough.
    const mayOverride = isAdmin(user)
    const acknowledged = new Set(mayOverride ? body.acknowledge : [])
    const blocking = lint.filter((f) => f.severity === "error" && !acknowledged.has(f.id))
    if (blocking.length > 0) {
      return c.json({ error: "unsafe_compose", code: "lint_errors", lint, blocking, canOverride: mayOverride }, 422)
    }

    // Unchanged text gets no new revision or history entry.
    const nextRev = body.text === row.composeText ? row.composeRev : updateComposeText(row.id, body.rev, body.text, user.id)
    recordEvent({ type: "compose.save", userId: user.id, slug: row.slug, detail: `rev ${nextRev}` })
    if (acknowledged.size > 0) {
      logger.warn(
        { slug: row.slug, userId: user.id, acknowledged: [...acknowledged] },
        "compose saved with acknowledged lint errors",
      )
    }
    return c.json({ rev: nextRev, lint, liveSessions: countLiveSessionsForSlug(row.slug) })
  },
)

authoring.get("/tutorials/:slug/history", withTutorial, (c) => {
  const row = c.get("tutorial")
  const kind = c.req.query("doc") === "compose" ? "compose" : "page"
  const pageId = kind === "compose" ? null : (c.req.query("pageId") ?? "")
  if (pageId !== null && getPage(pageId)?.tutorialId !== row.id) {
    return c.json({ error: "not found" }, 404)
  }
  return c.json({ kept: MAX_REVISIONS_PER_DOC, revisions: listRevisions(row.id, kind, pageId) })
})

authoring.get("/tutorials/:slug/history/:revisionId", withTutorial, (c) => {
  // Scoped to this tutorial, so a revision id belonging to another one reads as missing rather than as somebody else's text.
  const content = getRevisionContent(c.get("tutorial").id, c.req.param("revisionId"))
  if (content === null) return c.json({ error: "not found" }, 404)
  return c.json({ content })
})

// One stream per tutorial, not per page: browsers allow about six connections per origin. SSE, not a WebSocket, to stay out of the upgrade router in server.ts.
authoring.get("/tutorials/:slug/presence/events", (c) => {
  const slug = c.req.param("slug")
  if (!isValidSlug(slug)) return c.json({ error: "invalid slug" }, 400)
  // One function for every push, so a burst of changes queues a single message.
  const current = () => JSON.stringify(snapshot(slug))
  return sseStream(c, (push) => {
    push({ event: "presence", data: current })
    return presenceEvents.subscribe((changed) => {
      if (changed === slug) push({ event: "presence", data: current })
    })
  })
})

authoring.post(
  "/tutorials/:slug/presence",
  json(z.union([z.object({ leaving: z.literal(true) }), z.object({ doc: z.string().min(1) })])),
  (c) => {
    const user = c.get("user")
    const slug = c.req.param("slug")
    if (!isValidSlug(slug)) return c.json({ error: "invalid slug" }, 400)
    const body = c.req.valid("json")
    if ("leaving" in body) leave(slug, user.id)
    else heartbeat(slug, user.id, user.name ?? "Someone", body.doc)
    return c.json({ ok: true })
  },
)

authoring.post("/tutorials/:slug/assets", withTutorial, async (c) => {
  const user = c.get("user")
  const row = c.get("tutorial")
  if (!assetUploadLimiter(user.id)) {
    return c.json({ error: "Too many uploads — try again shortly" }, 429)
  }

  // Reject on the declared length before parseBody buffers the request. A chunked upload has no Content-Length, so the parsed size is checked again below.
  const declared = Number(c.req.header("content-length") ?? 0)
  if (declared > LIMITS.maxAssetBytes + 8192) {
    return c.json({ error: "That image is too large" }, 413)
  }

  const usage = assetUsage(row.id)
  if (usage.count >= LIMITS.maxAssetsPerTutorial) {
    return c.json({ error: `A tutorial may have at most ${LIMITS.maxAssetsPerTutorial} images` }, 409)
  }

  const form = await c.req.parseBody().catch(() => null)
  const file = form?.file
  if (!(file instanceof File)) return c.json({ error: "no file was uploaded" }, 400)

  const data = Buffer.from(await file.arrayBuffer())
  if (data.byteLength > LIMITS.maxAssetBytes) {
    return c.json({ error: "That image is too large" }, 413)
  }
  if (usage.bytes + data.byteLength > LIMITS.maxAssetBytesPerTutorial) {
    return c.json({ error: "This tutorial has no room left for more images" }, 409)
  }

  // The type comes from the bytes: Content-Type and the extension are caller-controlled, and this value is echoed in a response header.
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

  const asset = insertAsset({ tutorialId: row.id, name, contentType, data, uploadedBy: user.id })
  recordEvent({ type: "asset.upload", userId: user.id, slug: row.slug, detail: name })
  return c.json({ asset }, 201)
})

authoring.post(
  "/tutorials/:slug/assets/:assetId/delete",
  withTutorial,
  json(z.object({ force: z.boolean().default(false) })),
  (c) => {
    const row = c.get("tutorial")
    const asset = listDbAssets(row.id).find((a) => a.id === c.req.param("assetId"))
    if (!asset) return c.json({ error: "not found" }, 404)

    // Deleting an image that pages still reference turns them into broken markdown, so name the pages and make the caller confirm.
    const referencedBy = listDbPages(row.id)
      .filter((p) => p.content.includes(asset.name))
      .map((p) => p.id)
    if (referencedBy.length > 0 && !c.req.valid("json").force) {
      return c.json({ error: "still_referenced", referencedBy, name: asset.name }, 409)
    }

    deleteAsset(asset.id)
    recordEvent({ type: "asset.delete", userId: c.get("user").id, slug: row.slug, detail: asset.name })
    return c.json({ ok: true, referencedBy })
  },
)

authoring.post(
  "/tutorials/:slug/pages",
  withTutorial,
  json(
    z.object({
      pagesRev: rev,
      afterPageId: z.string().optional(),
      title: z.string().default(""),
      content: text(LIMITS.maxPageBytes, "The page").default(""),
    }),
  ),
  (c) => {
    const row = c.get("tutorial")
    const { pagesRev, ...opts } = c.req.valid("json")
    if (countDbPages(row.id) >= LIMITS.maxPagesPerTutorial) {
      return c.json({ error: `A tutorial may have at most ${LIMITS.maxPagesPerTutorial} pages` }, 409)
    }
    const { page, pagesRev: next } = createPage(row.id, pagesRev, opts)
    recordEvent({ type: "tutorial.update", userId: c.get("user").id, slug: row.slug, detail: "page added" })
    return c.json({ page: { id: page.id, position: page.position, title: page.title, rev: page.rev }, pagesRev: next }, 201)
  },
)

// Registered before /pages/:pageId — otherwise this literal path is captured by the parameter route as pageId="reorder" and 404s.
authoring.post(
  "/tutorials/:slug/pages/reorder",
  withTutorial,
  json(z.object({ pagesRev: rev, order: z.array(z.string()) })),
  (c) => {
    const { pagesRev, order } = c.req.valid("json")
    return c.json({ pagesRev: reorderPages(c.get("tutorial").id, pagesRev, order) })
  },
)

authoring.get("/tutorials/:slug/pages/:pageId", withTutorial, withPage, (c) => {
  const page = c.get("page")
  return c.json({
    id: page.id,
    position: page.position,
    title: page.title,
    content: page.content,
    rev: page.rev,
    updatedAt: page.updatedAt?.getTime() ?? null,
  })
})

authoring.post(
  "/tutorials/:slug/pages/:pageId",
  withTutorial,
  withPage,
  json(z.object({ rev, content: text(LIMITS.maxPageBytes, "The page"), title: z.string().optional() })),
  (c) => {
    const { rev, ...patch } = c.req.valid("json")
    return c.json({ rev: updatePage(c.get("page"), rev, patch, c.get("user").id) })
  },
)

authoring.post(
  "/tutorials/:slug/pages/:pageId/delete",
  withTutorial,
  json(z.object({ pagesRev: rev })),
  (c) => {
    const row = c.get("tutorial")
    const next = deletePage(row.id, c.req.valid("json").pagesRev, c.req.param("pageId"))
    recordEvent({ type: "tutorial.update", userId: c.get("user").id, slug: row.slug, detail: "page deleted" })
    return c.json({ pagesRev: next })
  },
)

export function registerAuthoringRoutes(app: App): void {
  app.route("/api/authoring", authoring)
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
