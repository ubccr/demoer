import fs from "fs"
import path from "path"
import yaml from "js-yaml"
import { tutorialsLog as log } from "../debug.js"
import {
  getDbTutorialBySlug,
  listDbTutorials,
  toMeta,
  toTutorialWithPages,
} from "./tutorial-store.js"
import { ensureComposeMirrored } from "./compose-mirror.js"
import type { TutorialMeta, TutorialWithPages, TutorialSessionInfo } from "../types.js"

export type { TutorialMeta, TutorialWithPages, TutorialSessionInfo }

const contentDir = process.env.CONTENT_DIR || path.join(process.cwd(), "..", "content")

interface ConfigYaml {
  title?: string
  description?: string
  difficulty?: string
  tags?: string[]
  primary?: string
}

interface ComposeYaml {
  services?: Record<string, {
    labels?: Record<string, string>
  }>
}

// Rejects path separators and traversal so path.join can never leave contentDir.
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/i

function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug)
}

// Stricter, for paths that are written. Lowercase-only because a case-insensitive filesystem folds "Foo" and "foo"; length-capped because the slug becomes a subdomain label.
const WRITE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const RESERVED_SLUGS = new Set(["api", "ws", "assets", "content", "new", "admin", "node_modules"])

export class BadSlugError extends Error {
  constructor(slug: string) {
    super(`invalid tutorial slug: ${JSON.stringify(slug)}`)
    this.name = "BadSlugError"
  }
}

export function assertValidSlug(slug: string): string {
  if (typeof slug !== "string" || !WRITE_SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) {
    throw new BadSlugError(slug)
  }
  return slug
}

/** The symlink check matters most: `content/evil -> /etc` would turn a compose save into an arbitrary host-file write. */
export function tutorialDir(slug: string): string {
  assertValidSlug(slug)
  const dir = path.resolve(contentDir, slug)
  if (dir !== path.join(path.resolve(contentDir), slug)) throw new BadSlugError(slug)

  const st = fs.lstatSync(dir, { throwIfNoEntry: false })
  if (st?.isSymbolicLink()) {
    log.error({ slug, dir }, "refusing to use a symlinked tutorial directory")
    throw new BadSlugError(slug)
  }
  return dir
}

// js-yaml v4's default schema has no code-executing types, so the risk is resource exhaustion.
const MAX_YAML_BYTES = 256 * 1024
const MAX_YAML_ALIASES = 100
const MAX_YAML_NODES = 50_000

// Alias expansion is exponential (billion laughs), so count aliases before parsing.
function aliasCount(text: string): number {
  return (text.match(/(?:^|[\s[{,])[&*][A-Za-z0-9_.\-]+/g) ?? []).length
}

// Not `JSON.stringify(x).length`: stringify on a bomb is itself the exhaustion.
function withinNodeBudget(value: unknown, budget = MAX_YAML_NODES): boolean {
  let seen = 0
  const walk = (v: unknown): boolean => {
    if (++seen > budget) return false
    if (Array.isArray(v)) return v.every(walk)
    if (v && typeof v === "object") return Object.values(v).every(walk)
    return true
  }
  return walk(value)
}

/** Returns null instead of throwing: one broken tutorial must not take down the listing. */
export function parseYamlSafely<T>(text: string, context: Record<string, unknown> = {}): T | null {
  if (text.length > MAX_YAML_BYTES) {
    log.warn({ ...context, bytes: text.length, max: MAX_YAML_BYTES }, "YAML file too large")
    return null
  }
  const aliases = aliasCount(text)
  if (aliases > MAX_YAML_ALIASES) {
    log.warn({ ...context, aliases, max: MAX_YAML_ALIASES }, "YAML file has too many aliases")
    return null
  }
  try {
    const parsed = yaml.load(text)
    if (typeof parsed !== "object" || parsed === null) return null
    if (!withinNodeBudget(parsed)) {
      log.warn({ ...context, max: MAX_YAML_NODES }, "YAML file expands to too many nodes")
      return null
    }
    return parsed as T
  } catch (err) {
    log.warn({ err, ...context }, "failed to parse YAML")
    return null
  }
}

// Runs on every launch request, so the parseYamlSafely limits also bound a hostile file already on disk.
function loadYamlFile<T>(filePath: string, slug: string): T | null {
  if (!fs.existsSync(filePath)) return null
  let text: string
  try {
    text = fs.readFileSync(filePath, "utf-8")
  } catch (err) {
    log.warn({ err, slug, filePath }, "failed to read YAML file")
    return null
  }
  return parseYamlSafely<T>(text, { slug, filePath })
}

function readConfig(slug: string): ConfigYaml | null {
  if (!isValidSlug(slug)) {
    log.warn({ slug }, "rejected invalid slug")
    return null
  }
  return loadYamlFile<ConfigYaml>(path.join(contentDir, slug, "config.yml"), slug)
}

// The fallback for tutorials with no database row, and the importer's source.

export type { ConfigYaml }

export function getContentDir(): string {
  return contentDir
}

export const readConfigFromDisk = readConfig

export function listContentDirNames(): string[] {
  if (!fs.existsSync(contentDir)) return []
  return fs
    .readdirSync(contentDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
}

/** Returns raw text on purpose: the importer stores it verbatim, and a js-yaml round trip would drop every comment. */
export function readDiskCompose(slug: string): string | null {
  if (!isValidSlug(slug)) return null
  const file = path.join(contentDir, slug, "container", "docker-compose.yml")
  if (!fs.existsSync(file)) return null
  try {
    return fs.readFileSync(file, "utf-8")
  } catch (err) {
    log.warn({ err, slug, file }, "failed to read compose file")
    return null
  }
}

export function readDiskPages(slug: string): { page: number; content: string }[] {
  if (!isValidSlug(slug)) return []
  const dir = path.join(contentDir, slug, "tutorial")
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md") && Number.isFinite(parseInt(f, 10)))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
    .map((f) => ({ page: parseInt(f, 10), content: fs.readFileSync(path.join(dir, f), "utf-8") }))
}

/** Shown read-only in the compose editor, so an author can see where a variable from container/.env comes from. */
export function listBuildContext(slug: string): { name: string; size: number; dir: boolean }[] {
  if (!isValidSlug(slug)) return []
  const dir = path.join(contentDir, slug, "container")
  if (!fs.existsSync(dir)) return []
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.name !== "docker-compose.yml" && !e.name.endsWith(".tmp"))
      .map((e) => {
        const p = path.join(dir, e.name)
        const st = fs.statSync(p, { throwIfNoEntry: false })
        return { name: e.name, size: st?.size ?? 0, dir: e.isDirectory() }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  } catch (err) {
    log.warn({ err, slug }, "failed to list the build context")
    return []
  }
}

export function listDiskPageFiles(slug: string): { name: string; path: string; size: number }[] {
  if (!isValidSlug(slug)) return []
  const dir = path.join(contentDir, slug, "tutorial")
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.endsWith(".md"))
    .map((e) => {
      const p = path.join(dir, e.name)
      return { name: e.name, path: p, size: fs.statSync(p).size }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Tutorials discoverable on disk: a directory with a readable config.yml. */
export function listDiskTutorials(): TutorialMeta[] {
  if (!fs.existsSync(contentDir)) return []
  const entries = fs.readdirSync(contentDir, { withFileTypes: true })
  const results: TutorialMeta[] = []

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const config = readConfig(entry.name)
    if (!config) continue

    results.push({
      slug: entry.name,
      title: config.title || entry.name,
      description: config.description || "",
      difficulty: config.difficulty || "",
      tags: config.tags || [],
    })
  }

  return results
}

export function getDiskTutorial(slug: string): TutorialWithPages | null {
  const config = readConfig(slug)
  if (!config) return null
  return {
    slug,
    title: config.title || slug,
    description: config.description || "",
    difficulty: config.difficulty || "",
    tags: config.tags || [],
    pages: readDiskPages(slug),
  }
}

// Database-first with a permanent fallback to disk: a `tutorial` row wins for its slug, and dropping a directory into CONTENT_DIR stays supported.

export interface ListOptions {
  /** Only for teachers and admins: a draft must never reach a learner. */
  includeDrafts?: boolean
}

export function listTutorials(opts: ListOptions = {}): TutorialMeta[] {
  const rows = listDbTutorials(opts.includeDrafts ?? false)
  const fromDb = rows.map(toMeta)

  // Suppress every slug that has a row, drafts included, so an unpublished tutorial cannot reappear through its disk copy.
  const claimed = new Set(listDbTutorials(true).map((r) => r.slug))
  const fromDisk = listDiskTutorials().filter((t) => !claimed.has(t.slug))

  return [...fromDb, ...fromDisk]
}

export function getTutorial(slug: string): TutorialWithPages | null {
  const row = getDbTutorialBySlug(slug)
  if (row) return toTutorialWithPages(row)
  return getDiskTutorial(slug)
}

export function isDraftTutorial(slug: string): boolean {
  return getDbTutorialBySlug(slug)?.status === "draft"
}

export function getSessionInfo(slug: string): TutorialSessionInfo | null {
  log.debug({ slug }, "getSessionInfo")
  if (!isValidSlug(slug)) return null

  // The compose directory is always on disk: build contexts, .env and Dockerfiles are never moved into the database.
  const composePath = path.join(contentDir, slug, "container")
  const composeFile = path.join(composePath, "docker-compose.yml")

  const row = getDbTutorialBySlug(slug)
  let primaryPreference: string
  let composeData: ComposeYaml | null

  if (row) {
    // The row's text decides service names and shells, but docker runs the file in composePath. If they differ, stop rather than attach terminals to the wrong container.
    const mirror = ensureComposeMirrored(row)
    if (!mirror.ok) {
      log.error(
        { slug, state: mirror.state, err: mirror.error },
        "compose mirror out of sync — refusing to launch",
      )
      return null
    }
    primaryPreference = row.primaryService
    composeData = parseYamlSafely<ComposeYaml>(row.composeText, { slug, source: "db" })
  } else {
    const config = readConfig(slug)
    if (!config) {
      log.debug({ slug }, "no config.yml found")
      return null
    }
    primaryPreference = config.primary || ""
    composeData = loadYamlFile<ComposeYaml>(composeFile, slug)
  }

  if (!composeData?.services) {
    log.debug({ composeFile }, "compose file missing or has no services")
    return null
  }

  if (Object.keys(composeData.services).length === 0) {
    log.debug({ composeFile }, "compose file has an empty services map")
    return null
  }

  // Labels: `demoer.exec: "false"` keeps a service running but without a terminal; `demoer.user` and `demoer.workdir` match `docker exec -u` and `-w`, defaulting to the image's.
  const serviceNames: string[] = []
  const shells = new Map<string, string>()
  const users = new Map<string, string>()
  const workdirs = new Map<string, string>()
  for (const [name, svc] of Object.entries(composeData.services)) {
    if (String(svc.labels?.["demoer.exec"] ?? "").toLowerCase() === "false") continue
    serviceNames.push(name)
    shells.set(name, svc.labels?.["demoer.shell"] || "/bin/sh")
    users.set(name, svc.labels?.["demoer.user"] || "")
    workdirs.set(name, svc.labels?.["demoer.workdir"] || "")
  }

  const [firstAttachable] = serviceNames
  if (!firstAttachable) {
    log.warn({ composeFile }, "every service sets demoer.exec=false — no attachable terminal")
    return null
  }

  // The primary terminal must be attachable; fall back to the first attachable service.
  const primary =
    primaryPreference && serviceNames.includes(primaryPreference)
      ? primaryPreference
      : firstAttachable
  log.debug({ composePath, primary, serviceNames, data: shells }, "getSessionInfo resolved")

  return { composePath, primary, serviceNames, shells, users, workdirs }
}
