import fs from "fs"
import path from "path"
import crypto from "crypto"
import { tutorialsLog as log } from "../debug.js"
import { assertValidSlug, tutorialDir } from "./tutorials.js"
import { recordMirrorFailure, recordMirrorSuccess, type TutorialRow } from "./tutorial-store.js"

/** getSessionInfo parses the database text for service names, but `docker compose up` reads the file. A launch is refused when they differ. The build context is never mirrored. */

export const COMPOSE_FILENAME = "docker-compose.yml"

/** in-sync: the file equals the database text, the only state a launch may proceed in. missing: no file. stale: our own older write, safe to overwrite. drift: edited outside the app, back up before overwriting. */
export type MirrorState = "in-sync" | "missing" | "stale" | "drift"

export interface MirrorStatus {
  state: MirrorState
  present: boolean
  size: number | null
  mtime: number | null
  /** The on-disk text, only when it differs from the database. */
  diskText?: string
}

export interface MirrorResult {
  ok: boolean
  state: MirrorState
  hash?: string
  error?: string
}

export function sha256(text: string | Buffer): string {
  return crypto.createHash("sha256").update(text).digest("hex")
}

export function composeDir(slug: string): string {
  return path.join(tutorialDir(slug), "container")
}

export function composeFilePath(slug: string): string {
  return path.join(composeDir(slug), COMPOSE_FILENAME)
}

function readDiskText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf-8")
  } catch {
    return null
  }
}

/** Recomputed on demand: a cached answer could be wrong the moment someone touches the file. */
export function inspectMirror(row: TutorialRow): MirrorStatus {
  const file = composeFilePath(row.slug)
  const st = fs.statSync(file, { throwIfNoEntry: false })
  if (!st?.isFile()) return { state: "missing", present: false, size: null, mtime: null }

  const diskText = readDiskText(file)
  if (diskText === null) return { state: "missing", present: false, size: null, mtime: null }

  const base = { present: true, size: st.size, mtime: st.mtimeMs }
  const diskHash = sha256(diskText)

  // Matching composeMirrorHash is not enough: it only says the file is the one we last wrote, and the database may have changed since.
  if (diskHash === sha256(row.composeText)) return { ...base, state: "in-sync" }

  // composeMirrorHash tells our own out-of-date write apart from someone else's edit.
  const state = diskHash === row.composeMirrorHash ? "stale" : "drift"
  return { ...base, state, diskText }
}

/** Atomic (temp file renamed into place) so a concurrent `docker compose up` never reads a half-written file. On drift the old file is kept as a timestamped backup. */
export function writeComposeMirror(row: TutorialRow, opts: { backupOnDrift?: boolean } = {}): MirrorResult {
  const slug = row.slug
  let dir: string
  try {
    assertValidSlug(slug)
    dir = composeDir(slug)
  } catch (err) {
    const error = (err as Error).message
    log.error({ slug, err }, "refusing to mirror compose to an unsafe path")
    return { ok: false, state: "drift", error }
  }

  const file = path.join(dir, COMPOSE_FILENAME)
  const tmp = path.join(dir, `.${COMPOSE_FILENAME}.${crypto.randomUUID()}.tmp`)

  try {
    // A "stale" file is one we wrote, so only drift is backed up.
    const before = inspectMirror(row)
    if (opts.backupOnDrift !== false && before.state === "drift" && before.diskText !== undefined) {
      const backup = `${file}.disk-${new Date().toISOString().replace(/[:.]/g, "-")}.bak`
      fs.writeFileSync(backup, before.diskText, { mode: 0o644 })
      log.warn({ slug, backup }, "compose file on disk differed from the database; kept a backup")
    }

    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(tmp, row.composeText, { mode: 0o644 })
    fs.renameSync(tmp, file)

    const hash = sha256(row.composeText)
    recordMirrorSuccess(row.id, hash)
    log.info({ slug, bytes: row.composeText.length }, "compose mirrored to disk")
    return { ok: true, state: "in-sync", hash }
  } catch (err) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      // The temp file may never have been created; nothing to clean up.
    }
    const e = err as NodeJS.ErrnoException
    // Node already prefixes errno messages with the code ("EACCES: permission denied, open '…'"), so only add it when it is missing.
    const error = e.message.startsWith(`${e.code}:`)
      ? e.message
      : `${e.code ?? "EUNKNOWN"}: ${e.message}`
    recordMirrorFailure(row.id, error)
    log.error({ slug, err }, "failed to mirror compose to disk")
    return { ok: false, state: "drift", error }
  }
}

/** Read-only by design: a launch reports a mismatch and never rewrites an operator's compose file. */
export function ensureComposeMirrored(row: TutorialRow): MirrorResult {
  const status = inspectMirror(row)
  if (status.state === "in-sync") return { ok: true, state: "in-sync" }

  const reason: Record<Exclude<MirrorState, "in-sync">, string> = {
    missing: "the compose file is missing from the content directory",
    stale: "the compose file on disk is older than the saved version",
    drift: "the compose file on disk was changed outside the app",
  }
  return { ok: false, state: status.state, error: reason[status.state] }
}
