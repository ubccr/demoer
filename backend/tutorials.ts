import fs from "fs"
import path from "path"
import yaml from "js-yaml"
import { tutorialsLog as log } from "./debug.js"
import {
  getDbTutorialBySlug,
  listDbTutorials,
  toMeta,
  toTutorialWithPages,
} from "./tutorial-store.js"
import { ensureComposeMirrored } from "./compose-mirror.js"
import type { TutorialMeta, TutorialWithPages, TutorialSessionInfo } from "./types.js"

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

// A slug must map to a single directory name under contentDir. Reject anything
// with path separators, traversal sequences, or other unexpected characters so
// it can never escape contentDir via path.join.
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/i

function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug)
}

// Stricter than SLUG_RE, for any path that will be *written* rather than read.
// Lowercase-only because a case-insensitive filesystem would fold "Foo" and
// "foo" into one directory behind two distinct database rows; length-capped
// because the slug becomes a directory name and a proxy subdomain label.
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

/**
 * Resolve a slug to its content directory, for callers that will write there.
 *
 * The regex above is the primary control; the two checks after it are defence in
 * depth for the day it is loosened. The symlink check is the important one: this
 * is the only place demoer writes to a path an authenticated user can influence,
 * and `content/evil -> /etc` would otherwise turn a compose save into an
 * arbitrary host-file write.
 */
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

// Ceilings for YAML we are about to parse. js-yaml v4's default schema has no
// code-executing types, so the risk here is resource exhaustion rather than RCE.
const MAX_YAML_BYTES = 256 * 1024
const MAX_YAML_ALIASES = 100
const MAX_YAML_NODES = 50_000

// Aliases are what make a billion-laughs payload explode: expansion is
// exponential in alias nesting, so a few hundred bytes can materialise gigabytes
// during load. Count them before handing the text to the parser.
function aliasCount(text: string): number {
  return (text.match(/(?:^|[\s[{,])[&*][A-Za-z0-9_.\-]+/g) ?? []).length
}

// Walk the parsed value with a hard budget. Deliberately not
// `JSON.stringify(x).length` — stringify on a bomb is itself the exhaustion.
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

/**
 * Parse YAML text under resource limits. Returns null on anything malformed or
 * oversized rather than throwing — one broken tutorial must not take down the
 * listing.
 */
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

// Parse a YAML file, returning null (rather than throwing) when the file is
// missing or malformed. getSessionInfo runs this on every launch request, so the
// limits in parseYamlSafely also bound a hostile file already sitting on disk.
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

// --- Disk primitives -------------------------------------------------------
// These read content/<slug>/ directly. They are the fallback layer for tutorials
// with no database row, and the source the importer reads from.

export type { ConfigYaml }

export function getContentDir(): string {
  return contentDir
}

export const readConfigFromDisk = readConfig

/** Directory names under contentDir that look like tutorials, valid slug or not. */
export function listContentDirNames(): string[] {
  if (!fs.existsSync(contentDir)) return []
  return fs
    .readdirSync(contentDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
}

/**
 * The raw text of a tutorial's compose file, or null when absent.
 *
 * Deliberately returns the bytes rather than a parsed object: the importer
 * stores this verbatim, and round-tripping through js-yaml would discard every
 * comment and reflow the file — including the commented-out `container_name`
 * lines some tutorials rely on as documentation.
 */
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

/** Numbered markdown pages on disk, ascending. */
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

/**
 * Shallow listing of the build context beside the compose file.
 *
 * These files are not editable in the app, but the compose editor shows them:
 * without the listing an author cannot tell why `${HPCTS_VERSION}` resolves,
 * since it comes from a container/.env this editor never displays.
 */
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

/** Non-markdown files sitting beside the pages — candidate image assets. */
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

// --- Public API ------------------------------------------------------------
//
// Database-first, with a permanent fallback to disk.
//
// A `tutorial` row wins for its slug; disk is consulted only for slugs with no
// row. The fallback is not a migration crutch — dropping a directory into
// CONTENT_DIR stays a supported way to publish, and one of the shipped examples
// is a 137 MB tree that should never round-trip through a browser.

export interface ListOptions {
  /**
   * Include unpublished tutorials. Only ever true for teachers and admins —
   * a draft must not reach a learner through any path.
   */
  includeDrafts?: boolean
}

export function listTutorials(opts: ListOptions = {}): TutorialMeta[] {
  const rows = listDbTutorials(opts.includeDrafts ?? false)
  const fromDb = rows.map(toMeta)

  // Dedupe by slug so an imported tutorial, which still has its config.yml on
  // disk, is not listed twice. Suppress every slug that has a row — including
  // rows filtered out as drafts above, since an unpublished tutorial must not
  // reappear via its disk copy.
  const claimed = new Set(listDbTutorials(true).map((r) => r.slug))
  const fromDisk = listDiskTutorials().filter((t) => !claimed.has(t.slug))

  return [...fromDb, ...fromDisk]
}

export function getTutorial(slug: string): TutorialWithPages | null {
  const row = getDbTutorialBySlug(slug)
  if (row) return toTutorialWithPages(row)
  return getDiskTutorial(slug)
}

/** Whether a slug resolves to an unpublished, database-backed tutorial. */
export function isDraftTutorial(slug: string): boolean {
  return getDbTutorialBySlug(slug)?.status === "draft"
}

export function getSessionInfo(slug: string): TutorialSessionInfo | null {
  log.debug({ slug }, "getSessionInfo")
  if (!isValidSlug(slug)) return null

  // The compose *directory* is always on disk, database-backed or not: `build:`
  // contexts, .env, Dockerfiles and seed data live there and are never moved
  // into the database. Only the compose file's text can come from a row.
  const composePath = path.join(contentDir, slug, "container")
  const composeFile = path.join(composePath, "docker-compose.yml")

  const row = getDbTutorialBySlug(slug)
  let primaryPreference: string
  let composeData: ComposeYaml | null

  if (row) {
    // The text below is what decides service names, shells and the primary
    // terminal; the file in composePath is what docker will actually run. If
    // they differ, every terminal could attach to the wrong container — so stop
    // rather than launch something we cannot describe.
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

  // A service opts out of terminal attachment with `labels: { demoer.exec: "false" }`.
  // Such services still run (so they can back proxied ports), but never get a shell
  // entry, never appear as a terminal tab, and can't be exec'd into over the WS.
  // `demoer.user` execs the terminal as a specific container user (name or uid,
  // matching `docker exec -u`). Absent/empty => the image's default user.
  // `demoer.workdir` execs the terminal in a specific directory (matching
  // `docker exec -w`). Absent/empty => the image's default workdir.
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

  // The primary (default) terminal must be an attachable service: honor the
  // configured preference when it is one, otherwise use the first attachable
  // service.
  const primary =
    primaryPreference && serviceNames.includes(primaryPreference)
      ? primaryPreference
      : firstAttachable
  log.debug({ composePath, primary, serviceNames, data: shells }, "getSessionInfo resolved")

  return { composePath, primary, serviceNames, shells, users, workdirs }
}
