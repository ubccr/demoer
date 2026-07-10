import fs from "fs"
import path from "path"
import yaml from "js-yaml"
import { tutorialsLog as log } from "./debug.js"
import type { TutorialPage, TutorialMeta, TutorialWithPages, TutorialSessionInfo } from "./types.js"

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

// Parse a YAML file, returning null (rather than throwing) when the file is
// missing or malformed — one broken tutorial must not take down the listing.
function loadYamlFile<T>(filePath: string, slug: string): T | null {
  if (!fs.existsSync(filePath)) return null
  try {
    const parsed = yaml.load(fs.readFileSync(filePath, "utf-8"))
    if (typeof parsed !== "object" || parsed === null) return null
    return parsed as T
  } catch (err) {
    log.warn({ err, slug, filePath }, "failed to parse YAML file")
    return null
  }
}

function readConfig(slug: string): ConfigYaml | null {
  if (!isValidSlug(slug)) {
    log.warn({ slug }, "rejected invalid slug")
    return null
  }
  return loadYamlFile<ConfigYaml>(path.join(contentDir, slug, "config.yml"), slug)
}

export function listTutorials(): TutorialMeta[] {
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

export function getTutorial(slug: string): TutorialWithPages | null {
  const config = readConfig(slug)
  if (!config) return null

  const tutorialDir = path.join(contentDir, slug, "tutorial")
  const pages: TutorialPage[] = []

  if (fs.existsSync(tutorialDir)) {
    // Pages are numbered markdown files ("1.md", "2.md", ...); anything else is ignored.
    const files = fs.readdirSync(tutorialDir)
      .filter((f) => f.endsWith(".md") && Number.isFinite(parseInt(f, 10)))
      .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))

    for (const file of files) {
      const content = fs.readFileSync(path.join(tutorialDir, file), "utf-8")
      pages.push({ page: parseInt(file, 10), content })
    }
  }

  return {
    slug,
    title: config.title || slug,
    description: config.description || "",
    difficulty: config.difficulty || "",
    tags: config.tags || [],
    pages,
  }
}

export function getSessionInfo(slug: string): TutorialSessionInfo | null {
  log.debug({ slug }, "getSessionInfo")
  const config = readConfig(slug)
  if (!config) {
    log.debug({ slug }, "no config.yml found")
    return null
  }

  const composePath = path.join(contentDir, slug, "container")
  const composeFile = path.join(composePath, "docker-compose.yml")
  const composeData = loadYamlFile<ComposeYaml>(composeFile, slug)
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

  // The primary (default) terminal must be an attachable service: honor
  // config.primary when it is one, otherwise use the first attachable service.
  const primary =
    config.primary && serviceNames.includes(config.primary)
      ? config.primary
      : firstAttachable
  log.debug({ composePath, primary, serviceNames, data: shells }, "getSessionInfo resolved")

  return { composePath, primary, serviceNames, shells, users, workdirs }
}
