import fs from "fs"
import { parseArgs } from "node:util"
import { z } from "zod"
import { db } from "../db/index.js"
import { ASSET_LIMITS } from "../../../shared/types.js"
import { configFields } from "./config-schema.js"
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

const configSchema = z.object(configFields)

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

const emptyResult = (slug: string, action: ImportResult["action"], note: string): ImportResult => ({
  slug,
  action,
  pages: 0,
  assets: 0,
  skippedAssets: [],
  composeBytes: 0,
  note,
})

function importOne(slug: string, opts: ImportOptions): ImportResult {
  const invalid = (note: string) => emptyResult(slug, "skipped-invalid", note)

  if (!isValidSlug(slug)) {
    return invalid("slug is not usable as a directory name")
  }

  const onDisk = readConfigFromDisk(slug)
  if (!onDisk) return invalid("no readable config.yml")
  // The same rules as the settings form: a config.yml that the form would refuse must not reach the database, where the editor would then fail to open it.
  const parsed = configSchema.safeParse({ ...onDisk, title: onDisk.title ?? slug })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return invalid(`config.yml: ${issue?.path.join(".")}: ${issue?.message}`)
  }
  const config = parsed.data

  const existing = getDbTutorialBySlug(slug)
  if (existing && !opts.overwrite) {
    return emptyResult(slug, "skipped-existing", "already in the database")
  }

  const composeText = readDiskCompose(slug) ?? ""

  const pages = readDiskPages(slug)

  // Collect assets before touching the database so a rejected file does not leave a half-imported tutorial behind.
  const assets: { name: string; data: Buffer; contentType: string }[] = []
  const skippedAssets: SkippedAsset[] = []
  for (const file of listDiskPageFiles(slug)) {
    // Assets are copied into SQLite, so size is a real cost; anything larger belongs in the container directory.
    if (file.size > ASSET_LIMITS.maxBytes) {
      skippedAssets.push({ name: file.name, reason: `${(file.size / 1048576).toFixed(1)} MB exceeds the ${ASSET_LIMITS.maxBytes / 1048576} MB limit` })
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
    slug,
    action: existing ? "replaced" : "imported",
    pages: pages.length,
    assets: assets.length,
    skippedAssets,
    composeBytes: Buffer.byteLength(composeText),
  }

  if (opts.dryRun) return result

  // One transaction, so a failure part-way leaves the tutorial that was there before.
  db.transaction(() => {
    // Replacing means dropping the old row; pages, assets and history follow by cascade. Its author and its published state are kept.
    if (existing) deleteTutorialRow(existing.id)

    const row = insertTutorial({
      slug,
      title: config.title,
      description: config.description,
      difficulty: config.difficulty,
      tags: config.tags,
      primaryService: config.primary,
      composeText,
      status: opts.publish ? "published" : (existing?.status ?? "draft"),
      authorId: existing?.authorId,
    })

    pages.forEach((p, i) => insertPage(row.id, i + 1, p.content))
    for (const a of assets) insertAsset({ tutorialId: row.id, ...a })
  })

  return result
}

export function importContent(opts: ImportOptions = {}): ImportResult[] {
  const slugs = opts.slug ? [opts.slug] : listContentDirNames()
  return slugs.map((slug) => {
    try {
      return importOne(slug, opts)
    } catch (err) {
      log.error({ err, slug }, "tutorial import failed")
      return emptyResult(slug, "failed", (err as Error).message)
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

/** Throws on an unknown option, and on `--slug` with no value: read as "every tutorial", that would turn a truncated command into an overwrite of all of them. */
export function parseImportArgs(argv: string[]): ImportOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      slug: { type: "string" },
      "dry-run": { type: "boolean" },
      overwrite: { type: "boolean" },
      publish: { type: "boolean" },
    },
  })
  if (values.slug === "") throw new Error("--slug needs a value")
  return { slug: values.slug, dryRun: values["dry-run"], overwrite: values.overwrite, publish: values.publish }
}
