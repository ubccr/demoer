import fs from "fs"
import { tutorialsLog as log } from "../debug.js"
import {
  getContentDir,
  isValidSlug,
  listContentDirNames,
  listDiskPageFiles,
  readConfigFromDisk,
  readDiskCompose,
  readDiskPages,
} from "./tutorials.js"
import {
  deleteTutorialRow,
  getDbTutorialBySlug,
  insertAsset,
  insertPage,
  insertTutorial,
} from "./tutorial-store.js"
import { sniffAssetType, sanitizeAssetName } from "./asset-types.js"

// Assets are copied into SQLite, so size is a real cost; anything larger belongs in the container directory.
const MAX_IMPORT_ASSET_BYTES = 2 * 1024 * 1024

export interface ImportOptions {
  slug?: string
  dryRun?: boolean
  overwrite?: boolean
  publish?: boolean
}

export interface SkippedAsset {
  name: string
  reason: string
}

export interface ImportResult {
  slug: string
  action: "imported" | "replaced" | "skipped-existing" | "skipped-invalid" | "failed"
  pages: number
  assets: number
  skippedAssets: SkippedAsset[]
  composeBytes: number
  note?: string
}

/** Slugs present on disk with a parseable config.yml but no database row. */
export function listUnimportedSlugs(): string[] {
  const out: string[] = []
  for (const name of listContentDirNames()) {
    if (!readConfigFromDisk(name)) continue
    if (getDbTutorialBySlug(name)) continue
    out.push(name)
  }
  return out
}

function importOne(slug: string, opts: ImportOptions): ImportResult {
  const base: ImportResult = {
    slug,
    action: "failed",
    pages: 0,
    assets: 0,
    skippedAssets: [],
    composeBytes: 0,
  }

  if (!isValidSlug(slug)) {
    return { ...base, action: "skipped-invalid", note: "slug is not usable as a directory name" }
  }

  const config = readConfigFromDisk(slug)
  if (!config) {
    return { ...base, action: "skipped-invalid", note: "no readable config.yml" }
  }

  const existing = getDbTutorialBySlug(slug)
  if (existing && !opts.overwrite) {
    return { ...base, action: "skipped-existing", note: "already in the database" }
  }

  const composeText = readDiskCompose(slug) ?? ""

  const pages = readDiskPages(slug)

  // Collect assets before touching the database so a rejected file does not leave a half-imported tutorial behind.
  const assets: { name: string; data: Buffer; contentType: string }[] = []
  const skippedAssets: SkippedAsset[] = []
  for (const file of listDiskPageFiles(slug)) {
    if (file.size > MAX_IMPORT_ASSET_BYTES) {
      skippedAssets.push({ name: file.name, reason: `${(file.size / 1048576).toFixed(1)} MB exceeds the 2 MB limit` })
      continue
    }
    const name = sanitizeAssetName(file.name)
    if (!name) {
      skippedAssets.push({ name: file.name, reason: "filename has no usable characters" })
      continue
    }
    let data: Buffer
    try {
      data = fs.readFileSync(file.path)
    } catch (err) {
      skippedAssets.push({ name: file.name, reason: `unreadable: ${(err as Error).message}` })
      continue
    }
    const contentType = sniffAssetType(data)
    if (!contentType) {
      skippedAssets.push({ name: file.name, reason: "not a PNG, JPEG, GIF or WebP" })
      continue
    }
    if (assets.some((a) => a.name === name)) {
      skippedAssets.push({ name: file.name, reason: `collides with ${name}` })
      continue
    }
    assets.push({ name, data, contentType })
  }

  const result: ImportResult = {
    ...base,
    action: existing ? "replaced" : "imported",
    pages: pages.length,
    assets: assets.length,
    skippedAssets,
    composeBytes: Buffer.byteLength(composeText),
  }

  if (opts.dryRun) return result

  // Replacing means dropping the old row; pages and assets follow by cascade.
  if (existing) deleteTutorialRow(existing.id)

  const row = insertTutorial({
    slug,
    title: config.title || slug,
    description: config.description || "",
    difficulty: config.difficulty || "",
    tags: config.tags ?? [],
    primaryService: config.primary || "",
    composeText,
    status: opts.publish ? "published" : "draft",
  })

  pages.forEach((p, i) => insertPage(row.id, i + 1, p.content))
  for (const a of assets) insertAsset({ tutorialId: row.id, ...a })

  return result
}

export function importContent(opts: ImportOptions = {}): ImportResult[] {
  const slugs = opts.slug ? [opts.slug] : listContentDirNames()
  return slugs.map((slug) => {
    try {
      return importOne(slug, opts)
    } catch (err) {
      log.error({ err, slug }, "tutorial import failed")
      return {
        slug,
        action: "failed" as const,
        pages: 0,
        assets: 0,
        skippedAssets: [],
        composeBytes: 0,
        note: (err as Error).message,
      }
    }
  })
}

export function formatImportResults(results: ImportResult[], opts: ImportOptions): string {
  const lines: string[] = []
  lines.push(`Content directory: ${getContentDir()}`)
  if (opts.dryRun) lines.push("Dry run — nothing was written.")
  lines.push("")
  lines.push("SLUG                 ACTION            PAGES  ASSETS  COMPOSE")
  lines.push("-".repeat(66))

  for (const r of results) {
    lines.push(
      [
        r.slug.padEnd(20),
        r.action.padEnd(17),
        String(r.pages).padStart(5),
        String(r.assets).padStart(7),
        r.composeBytes ? `  ${r.composeBytes} B` : "  none",
      ].join(" "),
    )
    if (r.note) lines.push(`  ${" ".repeat(20)} ${r.note}`)
    for (const s of r.skippedAssets) lines.push(`  skipped asset ${s.name}: ${s.reason}`)
  }

  const imported = results.filter((r) => r.action === "imported" || r.action === "replaced").length
  const failed = results.filter((r) => r.action === "failed").length
  lines.push("")
  lines.push(`${imported} imported, ${results.length - imported - failed} skipped, ${failed} failed.`)
  if (!opts.publish && imported > 0) {
    lines.push("Imported tutorials are drafts. Publish them in the app to make them visible.")
  }
  return lines.join("\n")
}

export function parseImportArgs(argv: string[]): ImportOptions {
  const opts: ImportOptions = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? ""
    if (arg === "--dry-run") opts.dryRun = true
    else if (arg === "--overwrite") opts.overwrite = true
    else if (arg === "--publish") opts.publish = true
    else if (arg === "--slug") opts.slug = argv[++i]
    else if (arg.startsWith("--slug=")) opts.slug = arg.slice("--slug=".length)
    else throw new Error(`unknown option: ${arg}`)
  }
  if (opts.slug !== undefined && !opts.slug) throw new Error("--slug needs a value")
  return opts
}
