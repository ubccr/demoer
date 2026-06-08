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

function readConfig(slug: string): ConfigYaml | null {
  if (!isValidSlug(slug)) {
    log.warn({ slug }, "rejected invalid slug")
    return null
  }
  const configPath = path.join(contentDir, slug, "config.yml")
  if (!fs.existsSync(configPath)) return null
  return yaml.load(fs.readFileSync(configPath, "utf-8")) as ConfigYaml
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
    const files = fs.readdirSync(tutorialDir)
      .filter((f) => f.endsWith(".md"))
      .sort((a, b) => parseInt(a) - parseInt(b))

    for (const file of files) {
      const pageNum = parseInt(file)
      if (isNaN(pageNum)) continue
      const content = fs.readFileSync(path.join(tutorialDir, file), "utf-8")
      pages.push({ page: pageNum, content })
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
  log.debug({ composeFile }, "looking for compose file")
  if (!fs.existsSync(composeFile)) {
    log.debug({ composeFile }, "docker-compose.yml not found")
    return null
  }

  const rawCompose = fs.readFileSync(composeFile, "utf-8")
  log.trace({ rawCompose }, "docker-compose.yml contents")
  const composeData = yaml.load(rawCompose) as ComposeYaml
  if (!composeData?.services) {
    log.debug("no services found in compose file")
    return null
  }

  const serviceNames = Object.keys(composeData.services)
  const shells = new Map<string, string>()

  for (const [name, svc] of Object.entries(composeData.services)) {
    const shell = svc.labels?.["demoer.shell"] || "/bin/sh"
    shells.set(name, shell)
  }

  log.debug({
    composePath,
    primary: config.primary || serviceNames[0],
    serviceNames,
    data: shells,
  }, "getSessionInfo resolved")

  return {
    composePath,
    primary: config.primary || serviceNames[0],
    serviceNames,
    shells,
  }
}
