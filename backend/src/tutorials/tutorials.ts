import fs from "fs"
import path from "path"
import { parse as parseYaml } from "yaml"
import { tutorialsLog as log } from "../debug.js"
import {
  getDbTutorialBySlug,
  listDbTutorials,
  listDbTutorialSlugs,
  toMeta,
  toTutorialWithPages,
} from "./tutorial-store.js"
import type { TutorialMeta, TutorialWithPages } from "../types.js"

const contentDir = process.env.CONTENT_DIR || path.join(process.cwd(), "..", "content")

interface ConfigYaml {
  title?: string
  description?: string
  difficulty?: string
  tags?: string[]
  primary?: string
}

interface ComposeYaml {
  services?: Record<string, unknown>
}

// No path separators or dots, so path.join can never leave contentDir. Lowercase-only because a case-insensitive filesystem folds "Foo" and "foo"; length-capped because the slug becomes a subdomain label.
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const RESERVED_SLUGS = new Set(["api", "ws", "assets", "content", "new", "admin", "node_modules"])

export function isValidSlug(slug: unknown): slug is string {
  return typeof slug === "string" && SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug)
}

export class BadSlugError extends Error {
  constructor(slug: string) {
    super(`invalid tutorial slug: ${JSON.stringify(slug)}`)
    this.name = "BadSlugError"
  }
}

export function assertValidSlug(slug: string): string {
  if (!isValidSlug(slug)) throw new BadSlugError(slug)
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

const MAX_YAML_BYTES = 256 * 1024

/** Returns null instead of throwing: one broken tutorial must not take down the listing. The size cap and the parser's alias limit (100 expansions, its default) bound a hostile file. */
export function parseYamlSafely<T>(text: string, context: Record<string, unknown> = {}): T | null {
  if (text.length > MAX_YAML_BYTES) {
    log.warn({ ...context, bytes: text.length, max: MAX_YAML_BYTES }, "YAML file too large")
    return null
  }
  try {
    // `merge` because compose files use `<<:` and docker compose resolves it.
    const parsed: unknown = parseYaml(text, { merge: true })
    return typeof parsed === "object" && parsed !== null ? (parsed as T) : null
  } catch (err) {
    log.warn({ err, ...context }, "failed to parse YAML")
    return null
  }
}

function readTextFile(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf-8")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn({ err, filePath }, "failed to read file")
    return null
  }
}

function loadYamlFile<T>(filePath: string, slug: string): T | null {
  const text = readTextFile(filePath)
  return text === null ? null : parseYamlSafely<T>(text, { slug, filePath })
}

export function readConfigFromDisk(slug: string): ConfigYaml | null {
  if (!isValidSlug(slug)) return null
  return loadYamlFile<ConfigYaml>(path.join(contentDir, slug, "config.yml"), slug)
}

// The fallback for tutorials with no database row, and the importer's source.

export type { ConfigYaml }

export function getContentDir(): string {
  return contentDir
}

export function listContentDirNames(): string[] {
  if (!fs.existsSync(contentDir)) return []
  return fs
    .readdirSync(contentDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
}

/** Returns raw text on purpose: the importer stores it verbatim, and a parse and re-serialise would drop every comment. */
export function readDiskCompose(slug: string): string | null {
  if (!isValidSlug(slug)) return null
  return readTextFile(path.join(contentDir, slug, "container", "docker-compose.yml"))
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
    const config = readConfigFromDisk(entry.name)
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
  const config = readConfigFromDisk(slug)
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
  const claimed = new Set(opts.includeDrafts ? rows.map((r) => r.slug) : listDbTutorialSlugs())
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

export interface LaunchSpec {
  /** The build context, and the working directory `docker compose` runs in. */
  dir: string
  composeText: string
  /** The configured primary service; may be empty or name a service that no longer exists. */
  primary: string
  /** In compose-file order, which is the order the terminal tabs follow. */
  serviceOrder: string[]
}

/** Returns null when the slug has nothing launchable. A database row supplies the compose text; a disk-only tutorial supplies its docker-compose.yml. */
export function getLaunchSpec(slug: string): LaunchSpec | null {
  if (!isValidSlug(slug)) return null

  const row = getDbTutorialBySlug(slug)
  const config = row ? null : readConfigFromDisk(slug)
  if (!row && !config) return null

  const composeText = row ? row.composeText : readDiskCompose(slug)
  const services = composeText ? parseYamlSafely<ComposeYaml>(composeText, { slug })?.services : null
  if (!composeText || !services || Object.keys(services).length === 0) {
    log.debug({ slug }, "compose file missing or has no services")
    return null
  }

  // Created on demand: a tutorial written in the browser has no build context until an operator adds one.
  const dir = path.join(tutorialDir(slug), "container")
  fs.mkdirSync(dir, { recursive: true })

  return {
    dir,
    composeText,
    primary: row ? row.primaryService : (config?.primary ?? ""),
    serviceOrder: Object.keys(services),
  }
}
