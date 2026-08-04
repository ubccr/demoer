import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm"
import { db, schema } from "./db/index.js"
import { tutorialsLog as log } from "./debug.js"
import type { TutorialMeta, TutorialWithPages, TutorialPage } from "./types.js"

const { tutorial, tutorialPage, tutorialAsset, documentRevision } = schema

/**
 * Saved versions kept per document, for the History tab.
 *
 * Five is a working window, not an archive: enough to undo a bad afternoon,
 * small enough that a 200-page tutorial cannot multiply a 512 KB page limit
 * into something that dominates the database.
 */
export const MAX_REVISIONS_PER_DOC = 5

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Append the version just saved, then drop anything past the newest few.
 *
 * Ordered by `rev` rather than by `createdAt`: rev is unique and increasing
 * within one document, because every update matches on the previous value,
 * while two saves inside the same second carry the same timestamp and would
 * make the prune order arbitrary.
 */
function recordRevision(
  tx: Tx,
  entry: {
    tutorialId: string
    kind: "page" | "compose"
    pageId: string | null
    rev: number
    content: string
    userId: string
  },
): void {
  tx.insert(documentRevision)
    .values({
      tutorialId: entry.tutorialId,
      kind: entry.kind,
      pageId: entry.pageId,
      rev: entry.rev,
      content: entry.content,
      savedBy: entry.userId,
    })
    .run()

  const scope = and(
    eq(documentRevision.tutorialId, entry.tutorialId),
    eq(documentRevision.kind, entry.kind),
    entry.pageId === null
      ? isNull(documentRevision.pageId)
      : eq(documentRevision.pageId, entry.pageId),
  )
  const ids = tx
    .select({ id: documentRevision.id })
    .from(documentRevision)
    .where(scope)
    .orderBy(desc(documentRevision.rev))
    .all()
  const stale = ids.slice(MAX_REVISIONS_PER_DOC).map((r) => r.id)
  if (stale.length > 0) {
    tx.delete(documentRevision).where(inArray(documentRevision.id, stale)).run()
  }
}

export type TutorialRow = typeof tutorial.$inferSelect
export type TutorialPageRow = typeof tutorialPage.$inferSelect

/**
 * Database access for authored tutorials.
 *
 * Reads are synchronous. better-sqlite3 is a synchronous driver, and the three
 * public functions in tutorials.ts (listTutorials / getTutorial / getSessionInfo)
 * are synchronous with four call sites that would all have to change otherwise —
 * including getSessionInfo, which sits on the container launch path. Drizzle's
 * .all() / .get() / .run() are the sync escape hatch for exactly this.
 */

export function toMeta(row: TutorialRow): TutorialMeta {
  return {
    slug: row.slug,
    title: row.title || row.slug,
    description: row.description,
    difficulty: row.difficulty,
    tags: row.tags ?? [],
  }
}

export function listDbTutorials(includeDrafts: boolean): TutorialRow[] {
  const q = db.select().from(tutorial)
  const rows = includeDrafts
    ? q.all()
    : q.where(eq(tutorial.status, "published")).all()
  return rows.sort((a, b) => a.slug.localeCompare(b.slug))
}

export function getDbTutorialBySlug(slug: string): TutorialRow | null {
  return db.select().from(tutorial).where(eq(tutorial.slug, slug)).get() ?? null
}

export function getDbTutorialById(id: string): TutorialRow | null {
  return db.select().from(tutorial).where(eq(tutorial.id, id)).get() ?? null
}

export function listDbPages(tutorialId: string): TutorialPageRow[] {
  return db
    .select()
    .from(tutorialPage)
    .where(eq(tutorialPage.tutorialId, tutorialId))
    // created_at and id break ties deterministically: `position` is deliberately
    // non-unique so the reorder transaction can assign 1..N in one pass.
    .orderBy(asc(tutorialPage.position), asc(tutorialPage.createdAt), asc(tutorialPage.id))
    .all()
}

/** Build the reader-facing shape from a row, matching the on-disk loader. */
export function toTutorialWithPages(row: TutorialRow): TutorialWithPages {
  const pages: TutorialPage[] = listDbPages(row.id).map((p, i) => ({
    // Renumber densely on read so a gap left by a crashed write can never make a
    // page unreachable — `?page=N` indexes this array.
    page: i + 1,
    content: p.content,
    id: p.id,
    title: p.title || undefined,
  }))
  return { ...toMeta(row), pages }
}

export function getDbTutorialWithPages(slug: string): TutorialWithPages | null {
  const row = getDbTutorialBySlug(slug)
  return row ? toTutorialWithPages(row) : null
}

// --- Assets -----------------------------------------------------------------

export interface AssetMeta {
  id: string
  name: string
  contentType: string
  size: number
  sha256: string
  createdAt: Date
}

/** Metadata only — never selects the blob, so listing stays cheap. */
export function listDbAssets(tutorialId: string): AssetMeta[] {
  return db
    .select({
      id: tutorialAsset.id,
      name: tutorialAsset.name,
      contentType: tutorialAsset.contentType,
      size: tutorialAsset.size,
      sha256: tutorialAsset.sha256,
      createdAt: tutorialAsset.createdAt,
    })
    .from(tutorialAsset)
    .where(eq(tutorialAsset.tutorialId, tutorialId))
    .orderBy(asc(tutorialAsset.name))
    .all()
}

export function getDbAsset(tutorialId: string, name: string) {
  return (
    db
      .select()
      .from(tutorialAsset)
      // Exact equality on the name. No path is ever constructed from it, which is
      // why blob storage removes traversal from the asset surface entirely.
      .where(and(eq(tutorialAsset.tutorialId, tutorialId), eq(tutorialAsset.name, name)))
      .get() ?? null
  )
}

export function assetUsage(tutorialId: string): { count: number; bytes: number } {
  const row = db
    .select({
      count: sql<number>`count(*)`,
      bytes: sql<number>`coalesce(sum(${tutorialAsset.size}), 0)`,
    })
    .from(tutorialAsset)
    .where(eq(tutorialAsset.tutorialId, tutorialId))
    .get()
  return { count: row?.count ?? 0, bytes: row?.bytes ?? 0 }
}

// --- Creation (used by the importer and the authoring API) -------------------

export interface NewTutorialInput {
  slug: string
  title?: string
  description?: string
  difficulty?: string
  tags?: string[]
  primaryService?: string
  composeText?: string
  composeMirrorHash?: string | null
  status?: "draft" | "published"
  authorId?: string | null
}

export function insertTutorial(input: NewTutorialInput): TutorialRow {
  const id = crypto.randomUUID()
  const now = new Date()
  db.insert(tutorial)
    .values({
      id,
      slug: input.slug,
      title: input.title ?? "",
      description: input.description ?? "",
      difficulty: input.difficulty ?? "",
      tags: input.tags ?? [],
      primaryService: input.primaryService ?? "",
      composeText: input.composeText ?? "",
      composeMirrorHash: input.composeMirrorHash ?? null,
      composeMirroredAt: input.composeMirrorHash ? now : null,
      status: input.status ?? "draft",
      authorId: input.authorId ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .run()
  const row = getDbTutorialById(id)
  if (!row) throw new Error(`tutorial ${input.slug} vanished immediately after insert`)
  log.info({ slug: input.slug, id, status: row.status }, "tutorial row created")
  return row
}

export function insertPage(
  tutorialId: string,
  position: number,
  content: string,
  title = "",
): TutorialPageRow {
  const id = crypto.randomUUID()
  const now = new Date()
  db.insert(tutorialPage)
    .values({ id, tutorialId, position, title, content, createdAt: now, updatedAt: now })
    .run()
  const row = db.select().from(tutorialPage).where(eq(tutorialPage.id, id)).get()
  if (!row) throw new Error("page vanished immediately after insert")
  return row
}

export function insertAsset(input: {
  tutorialId: string
  name: string
  contentType: string
  data: Buffer
  sha256: string
  uploadedBy?: string | null
}): AssetMeta {
  const id = crypto.randomUUID()
  db.insert(tutorialAsset)
    .values({
      id,
      tutorialId: input.tutorialId,
      name: input.name,
      contentType: input.contentType,
      size: input.data.byteLength,
      sha256: input.sha256,
      data: input.data,
      uploadedBy: input.uploadedBy ?? null,
      createdAt: new Date(),
    })
    .run()
  return {
    id,
    name: input.name,
    contentType: input.contentType,
    size: input.data.byteLength,
    sha256: input.sha256,
    createdAt: new Date(),
  }
}

/** Delete a tutorial row. Pages and assets go with it via ON DELETE CASCADE. */
export function deleteTutorialRow(id: string): void {
  db.delete(tutorial).where(eq(tutorial.id, id)).run()
}

// --- Revision-guarded writes -------------------------------------------------
//
// Every editable document carries an integer revision. A write states the
// revision it was based on and is applied only if that is still current, in the
// same statement that increments it. Zero rows affected means somebody else got
// there first, and the caller turns that into a 409 carrying the current text.
//
// The three counters on `tutorial` are independent on purpose: editing the
// compose file must not conflict with a colleague fixing a typo on page 2.

export class StaleRevisionError extends Error {
  constructor(
    readonly doc: string,
    readonly yourRev: number,
    readonly currentRev: number,
  ) {
    super(`stale revision for ${doc}: had ${yourRev}, current is ${currentRev}`)
    this.name = "StaleRevisionError"
  }
}

export interface ConfigUpdate {
  title: string
  description: string
  difficulty: string
  tags: string[]
  primaryService: string
}

/** Returns the new configRev, or null when the supplied rev was stale. */
export function updateConfig(
  id: string,
  rev: number,
  patch: ConfigUpdate,
  userId: string,
): number | null {
  const rows = db
    .update(tutorial)
    .set({
      ...patch,
      configRev: sql`${tutorial.configRev} + 1`,
      updatedAt: new Date(),
      updatedBy: userId,
    })
    .where(and(eq(tutorial.id, id), eq(tutorial.configRev, rev)))
    .returning({ rev: tutorial.configRev })
    .all()
  return rows[0]?.rev ?? null
}

export function updateComposeText(
  id: string,
  rev: number,
  text: string,
  userId: string,
): number | null {
  // One transaction so a version is never recorded for a write that lost the
  // revision race, and never missing for one that won it.
  return db.transaction((tx) => {
    const rows = tx
      .update(tutorial)
      .set({
        composeText: text,
        composeRev: sql`${tutorial.composeRev} + 1`,
        updatedAt: new Date(),
        updatedBy: userId,
      })
      .where(and(eq(tutorial.id, id), eq(tutorial.composeRev, rev)))
      .returning({ rev: tutorial.composeRev })
      .all()
    const next = rows[0]?.rev ?? null
    if (next !== null) {
      recordRevision(tx, {
        tutorialId: id,
        kind: "compose",
        pageId: null,
        rev: next,
        content: text,
        userId,
      })
    }
    return next
  })
}

export function setStatus(
  id: string,
  rev: number,
  status: "draft" | "published",
  userId: string,
): number | null {
  const rows = db
    .update(tutorial)
    .set({ status, configRev: sql`${tutorial.configRev} + 1`, updatedAt: new Date(), updatedBy: userId })
    .where(and(eq(tutorial.id, id), eq(tutorial.configRev, rev)))
    .returning({ rev: tutorial.configRev })
    .all()
  return rows[0]?.rev ?? null
}

/** Force a tutorial back to draft, ignoring revisions. Used when the mirror breaks. */
export function forceUnpublish(id: string): void {
  db.update(tutorial)
    .set({ status: "draft", configRev: sql`${tutorial.configRev} + 1` })
    .where(eq(tutorial.id, id))
    .run()
}

export function updatePage(
  pageId: string,
  rev: number,
  patch: { content: string; title?: string },
  userId: string,
): number | null {
  return db.transaction((tx) => {
    const rows = tx
      .update(tutorialPage)
      .set({
        content: patch.content,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        rev: sql`${tutorialPage.rev} + 1`,
        updatedAt: new Date(),
        updatedBy: userId,
      })
      .where(and(eq(tutorialPage.id, pageId), eq(tutorialPage.rev, rev)))
      .returning({ rev: tutorialPage.rev, tutorialId: tutorialPage.tutorialId })
      .all()
    const row = rows[0]
    if (!row) return null
    recordRevision(tx, {
      tutorialId: row.tutorialId,
      kind: "page",
      pageId,
      rev: row.rev,
      content: patch.content,
      userId,
    })
    return row.rev
  })
}

export interface RevisionSummary {
  id: string
  rev: number
  /** Size of the saved text, so the list can show it without sending it. */
  bytes: number
  savedBy: { id: string; name: string } | null
  createdAt: number
}

/**
 * The saved versions of one document, newest first.
 *
 * Content is left out on purpose. Five versions of a 512 KB page is 2.5 MB, and
 * the list only needs to say who and when; the text is fetched for the one
 * version the reader opens.
 */
export function listRevisions(
  tutorialId: string,
  kind: "page" | "compose",
  pageId: string | null,
): RevisionSummary[] {
  const rows = db
    .select({
      id: documentRevision.id,
      rev: documentRevision.rev,
      content: documentRevision.content,
      createdAt: documentRevision.createdAt,
      userId: schema.user.id,
      userName: schema.user.name,
    })
    .from(documentRevision)
    .leftJoin(schema.user, eq(schema.user.id, documentRevision.savedBy))
    .where(
      and(
        eq(documentRevision.tutorialId, tutorialId),
        eq(documentRevision.kind, kind),
        pageId === null ? isNull(documentRevision.pageId) : eq(documentRevision.pageId, pageId),
      ),
    )
    .orderBy(desc(documentRevision.rev))
    .all()

  return rows.map((r) => ({
    id: r.id,
    rev: r.rev,
    bytes: Buffer.byteLength(r.content),
    savedBy: r.userId ? { id: r.userId, name: r.userName ?? "" } : null,
    createdAt: r.createdAt.getTime(),
  }))
}

/**
 * One version's text. Scoped to the tutorial the caller already passed
 * authorization for, so a revision id from another tutorial reads as missing.
 */
export function getRevisionContent(tutorialId: string, revisionId: string): string | null {
  const row = db
    .select({ content: documentRevision.content })
    .from(documentRevision)
    .where(and(eq(documentRevision.id, revisionId), eq(documentRevision.tutorialId, tutorialId)))
    .get()
  return row?.content ?? null
}

export function getPage(pageId: string): TutorialPageRow | null {
  return db.select().from(tutorialPage).where(eq(tutorialPage.id, pageId)).get() ?? null
}

/**
 * Structural page operations. Each checks pagesRev, then renumbers densely, all
 * inside one transaction so a concurrent read never sees a gap or a duplicate.
 */

export function createPage(
  tutorialId: string,
  pagesRev: number,
  opts: { afterPageId?: string; title?: string; content?: string },
): { page: TutorialPageRow; pagesRev: number } {
  return db.transaction((tx) => {
    const current = tx.select().from(tutorial).where(eq(tutorial.id, tutorialId)).get()
    if (!current) throw new Error("tutorial not found")
    if (current.pagesRev !== pagesRev) {
      throw new StaleRevisionError("pages", pagesRev, current.pagesRev)
    }

    const existing = tx
      .select()
      .from(tutorialPage)
      .where(eq(tutorialPage.tutorialId, tutorialId))
      .orderBy(asc(tutorialPage.position), asc(tutorialPage.createdAt), asc(tutorialPage.id))
      .all()

    const afterIdx = opts.afterPageId ? existing.findIndex((p) => p.id === opts.afterPageId) : -1
    // Unknown afterPageId appends rather than failing: the page it named may have
    // just been deleted, and appending is the harmless reading of the intent.
    const insertAt = afterIdx >= 0 ? afterIdx + 1 : existing.length

    const id = crypto.randomUUID()
    const now = new Date()
    tx.insert(tutorialPage)
      .values({
        id,
        tutorialId,
        position: insertAt + 1,
        title: opts.title ?? "",
        content: opts.content ?? "",
        createdAt: now,
        updatedAt: now,
      })
      .run()

    // Shift everything at or after the insertion point down by one.
    existing.slice(insertAt).forEach((p, i) => {
      tx.update(tutorialPage)
        .set({ position: insertAt + i + 2 })
        .where(eq(tutorialPage.id, p.id))
        .run()
    })

    const rev = tx
      .update(tutorial)
      .set({ pagesRev: sql`${tutorial.pagesRev} + 1`, updatedAt: now })
      .where(eq(tutorial.id, tutorialId))
      .returning({ rev: tutorial.pagesRev })
      .all()[0]!.rev

    const page = tx.select().from(tutorialPage).where(eq(tutorialPage.id, id)).get()!
    return { page, pagesRev: rev }
  })
}

export function deletePage(tutorialId: string, pagesRev: number, pageId: string): number {
  return db.transaction((tx) => {
    const current = tx.select().from(tutorial).where(eq(tutorial.id, tutorialId)).get()
    if (!current) throw new Error("tutorial not found")
    if (current.pagesRev !== pagesRev) {
      throw new StaleRevisionError("pages", pagesRev, current.pagesRev)
    }

    const existing = tx
      .select()
      .from(tutorialPage)
      .where(eq(tutorialPage.tutorialId, tutorialId))
      .orderBy(asc(tutorialPage.position), asc(tutorialPage.createdAt), asc(tutorialPage.id))
      .all()
    if (!existing.some((p) => p.id === pageId)) throw new Error("page not found")
    if (existing.length <= 1) throw new Error("a tutorial must keep at least one page")

    tx.delete(tutorialPage).where(eq(tutorialPage.id, pageId)).run()
    existing
      .filter((p) => p.id !== pageId)
      .forEach((p, i) => {
        tx.update(tutorialPage).set({ position: i + 1 }).where(eq(tutorialPage.id, p.id)).run()
      })

    return tx
      .update(tutorial)
      .set({ pagesRev: sql`${tutorial.pagesRev} + 1`, updatedAt: new Date() })
      .where(eq(tutorial.id, tutorialId))
      .returning({ rev: tutorial.pagesRev })
      .all()[0]!.rev
  })
}

export function reorderPages(tutorialId: string, pagesRev: number, order: string[]): number {
  return db.transaction((tx) => {
    const current = tx.select().from(tutorial).where(eq(tutorial.id, tutorialId)).get()
    if (!current) throw new Error("tutorial not found")
    if (current.pagesRev !== pagesRev) {
      throw new StaleRevisionError("pages", pagesRev, current.pagesRev)
    }

    const existing = tx
      .select({ id: tutorialPage.id })
      .from(tutorialPage)
      .where(eq(tutorialPage.tutorialId, tutorialId))
      .all()

    // The client must send the complete set. A partial list would make the
    // operation order-dependent and would silently drop pages; requiring a full
    // permutation makes it idempotent and makes a lost update detectable.
    const have = new Set(existing.map((p) => p.id))
    const want = new Set(order)
    if (order.length !== existing.length || want.size !== order.length) {
      throw new Error("order must list every page exactly once")
    }
    for (const id of order) if (!have.has(id)) throw new Error("order names an unknown page")

    order.forEach((id, i) => {
      tx.update(tutorialPage).set({ position: i + 1 }).where(eq(tutorialPage.id, id)).run()
    })

    return tx
      .update(tutorial)
      .set({ pagesRev: sql`${tutorial.pagesRev} + 1`, updatedAt: new Date() })
      .where(eq(tutorial.id, tutorialId))
      .returning({ rev: tutorial.pagesRev })
      .all()[0]!.rev
  })
}

export function deleteAsset(assetId: string): void {
  db.delete(tutorialAsset).where(eq(tutorialAsset.id, assetId)).run()
}

export function countTutorialsByAuthor(authorId: string): number {
  return (
    db
      .select({ n: sql<number>`count(*)` })
      .from(tutorial)
      .where(eq(tutorial.authorId, authorId))
      .get()?.n ?? 0
  )
}

// --- Mirror bookkeeping ------------------------------------------------------

export function recordMirrorSuccess(id: string, hash: string): void {
  db.update(tutorial)
    .set({ composeMirrorHash: hash, composeMirroredAt: new Date(), composeMirrorError: null })
    .where(eq(tutorial.id, id))
    .run()
}

export function recordMirrorFailure(id: string, error: string): void {
  db.update(tutorial).set({ composeMirrorError: error }).where(eq(tutorial.id, id)).run()
}
