import fs from "fs"
import path from "path"
import crypto from "crypto"
import { tutorialsLog as log } from "./debug.js"
import { assertValidSlug, tutorialDir } from "./tutorials.js"
import { recordMirrorFailure, recordMirrorSuccess, type TutorialRow } from "./tutorial-store.js"

/**
 * Keeps content/<slug>/container/docker-compose.yml identical to the compose
 * text held in the database.
 *
 * This exists because the two halves of a launch read from different places:
 * getSessionInfo parses the compose *text* to work out service names, shells and
 * the primary terminal, while composeUp runs `docker compose up` against the
 * *directory* and therefore reads the file. If those disagree, demoer attaches
 * terminals to a service map that does not describe the containers it just
 * started. So the file is the mirror, the database is the source, and a launch
 * is refused outright when they differ rather than papering over it.
 *
 * The build context — Dockerfiles, scripts, .env, seed data — is never mirrored.
 * It lives on disk only and is not editable in the app.
 */

export const COMPOSE_FILENAME = "docker-compose.yml"

/**
 * - `in-sync` — the file is byte-identical to the database text. The only state
 *   in which a launch may proceed.
 * - `missing` — no file on disk.
 * - `stale`   — the file is exactly what we last wrote, but the database has
 *   moved on since. Overwriting it loses nothing.
 * - `drift`   — the file is neither what we wrote nor what we hold, so someone
 *   edited it outside the app. Overwriting it needs a backup first.
 */
export type MirrorState = "in-sync" | "missing" | "stale" | "drift"

export interface MirrorStatus {
  state: MirrorState
  /** Present on disk at all? */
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

/**
 * Compare the file on disk against the database, without writing anything.
 *
 * Recomputed on demand rather than cached: it is one small file read plus a
 * hash, and a stored answer could be wrong the moment someone touches the file.
 */
export function inspectMirror(row: TutorialRow): MirrorStatus {
  const file = composeFilePath(row.slug)
  const st = fs.statSync(file, { throwIfNoEntry: false })
  if (!st?.isFile()) return { state: "missing", present: false, size: null, mtime: null }

  const diskText = readDiskText(file)
  if (diskText === null) return { state: "missing", present: false, size: null, mtime: null }

  const base = { present: true, size: st.size, mtime: st.mtimeMs }
  const diskHash = sha256(diskText)

  // In sync means one thing only: the bytes docker will read are the bytes we
  // hold. Matching composeMirrorHash is NOT sufficient — that only says the file
  // is the one we last wrote, and if the database has changed since, docker would
  // start containers that the parsed service map does not describe.
  if (diskHash === sha256(row.composeText)) return { ...base, state: "in-sync" }

  // Not in sync. composeMirrorHash now serves its real purpose: telling our own
  // out-of-date write apart from somebody else's edit.
  const state = diskHash === row.composeMirrorHash ? "stale" : "drift"
  return { ...base, state, diskText }
}

/**
 * Write the database's compose text to disk.
 *
 * The write is atomic — a temp file renamed into place — because a concurrent
 * `docker compose up` must never observe a half-written file. On drift the
 * previous on-disk file is kept as a timestamped backup: it may be an operator's
 * hand edit, and silently discarding it would be the wrong kind of surprise.
 */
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
    // Only a genuine outside edit is worth preserving. A "stale" file is one we
    // wrote ourselves, so backing it up would just litter the content directory.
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
    // Node already prefixes errno messages with the code ("EACCES: permission
    // denied, open '…'"), so only add it when it is missing.
    const error = e.message.startsWith(`${e.code}:`)
      ? e.message
      : `${e.code ?? "EUNKNOWN"}: ${e.message}`
    recordMirrorFailure(row.id, error)
    log.error({ slug, err }, "failed to mirror compose to disk")
    return { ok: false, state: "drift", error }
  }
}

/**
 * Assert that the file `docker compose` will read matches the text we are about
 * to parse. Used on the launch path.
 *
 * Read-only by design: it reports rather than repairs. A launch that quietly
 * rewrote an operator's compose file would be a worse failure than one that
 * stops and says why.
 */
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
