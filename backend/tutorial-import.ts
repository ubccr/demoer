import fs from "fs"
import crypto from "crypto"
import { tutorialsLog as log } from "./debug.js"
import {
  assertValidSlug,
  BadSlugError,
  getContentDir,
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

// Assets are copied into SQLite, so a large one is a real cost. Tutorial images
// are screenshots and diagrams; anything past this is a build artefact that
// belongs in the container directory, not in a page.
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
  composeHash: string | null
  note?: string
}

function sha256(text: string | Buffer): string {
  return crypto.createHash("sha256").update(text).digest("hex")
}

/** Slugs present on disk with a parseable config.yml but no database row. */
export function listUnimportedSlugs(): string[] {
  const out: string[] = []
  for (const name of listContentDirNames()) {
    try {
      assertValidSlug(name)
    } catch {
      continue
    }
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
    composeHash: null,
  }

  try {
    assertValidSlug(slug)
  } catch (err) {
    if (err instanceof BadSlugError) {
      return { ...base, action: "skipped-invalid", note: "slug is not usable as a directory name" }
    }
    throw err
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
  const composeHash = composeText ? sha256(composeText) : null

  const pages = readDiskPages(slug)

  // Collect assets before touching the database so a rejected file does not
  // leave a half-imported tutorial behind.
  const assets: { name: string; data: Buffer; contentType: string; sha256: string }[] = []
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
    assets.push({ name, data, contentType, sha256: sha256(data) })
  }

  const result: ImportResult = {
    ...base,
    action: existing ? "replaced" : "imported",
    pages: pages.length,
    assets: assets.length,
    skippedAssets,
    composeBytes: Buffer.byteLength(composeText),
    composeHash,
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
    // The file on disk *is* the source here, so it is already in sync — record
    // the hash without writing anything back.
    composeMirrorHash: composeHash,
    status: opts.publish ? "published" : "draft",
  })

  pages.forEach((p, i) => insertPage(row.id, i + 1, p.content))
  for (const a of assets) {
    insertAsset({
      tutorialId: row.id,
      name: a.name,
      contentType: a.contentType,
      data: a.data,
      sha256: a.sha256,
    })
  }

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
        composeHash: null,
        note: (err as Error).message,
      }
    }
  })
}

/** Human-readable report for the CLI. */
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

/** Parse the `demoer import-content [...]` argv tail. */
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
