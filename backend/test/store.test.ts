import { describe, it, expect } from "vitest"
import { db, schema } from "../src/db/index.js"
import {
  assetUsage,
  countDbPages,
  createPage,
  deletePage,
  deleteTutorialRow,
  getPage,
  getRevisionContent,
  insertAsset,
  insertPage,
  insertTutorial,
  InvalidOperationError,
  listDbAssets,
  listDbPages,
  listDbTutorials,
  listRevisions,
  MAX_REVISIONS_PER_DOC,
  NotFoundError,
  reorderPages,
  setStatus,
  StaleRevisionError,
  toTutorialWithPages,
  updateComposeText,
  updateConfig,
  updatePage,
} from "../src/tutorials/tutorial-store.js"

let n = 0
function tutorialWithPages(pages: number) {
  const row = insertTutorial({ slug: `t${++n}`, title: "T", composeText: "services: {}" })
  const ids = Array.from({ length: pages }, (_, i) => insertPage(row.id, i + 1, `page ${i + 1}`).id)
  return { row, ids }
}
const order = (tutorialId: string) => listDbPages(tutorialId).map((p) => p.id)
const positions = (tutorialId: string) => listDbPages(tutorialId).map((p) => p.position)

// document_revision.saved_by references user.id.
db.insert(schema.user).values({ id: "u1", name: "Author", email: "author@example.test", role: "teacher" }).run()

describe("tutorial rows", () => {
  it("starts as a draft at revision 1 of every document", () => {
    const { row } = tutorialWithPages(0)
    expect(row).toMatchObject({ status: "draft", configRev: 1, composeRev: 1, pagesRev: 1, tags: [] })
  })

  it("lists published tutorials only unless drafts are asked for, ordered by slug", () => {
    const a = insertTutorial({ slug: "zz-published", status: "published" })
    insertTutorial({ slug: "aa-draft" })
    const published = listDbTutorials(false).map((r) => r.slug)
    expect(published).toContain(a.slug)
    expect(published).not.toContain("aa-draft")
    const all = listDbTutorials(true).map((r) => r.slug)
    expect(all).toEqual([...all].sort())
    expect(all).toContain("aa-draft")
  })

  it("takes pages, assets and history with it when deleted", () => {
    const { row, ids } = tutorialWithPages(2)
    updatePage(getPage(ids[0]!)!, 1, { content: "v2" }, "u1")
    insertAsset({ tutorialId: row.id, name: "a.png", contentType: "image/png", data: Buffer.from("x") })
    deleteTutorialRow(row.id)
    expect(countDbPages(row.id)).toBe(0)
    expect(listDbAssets(row.id)).toEqual([])
    expect(listRevisions(row.id, "page", ids[0]!)).toEqual([])
  })
})

describe("revision-guarded writes", () => {
  it("bumps configRev and refuses a stale one", () => {
    const { row } = tutorialWithPages(1)
    const patch = { title: "New", description: "", difficulty: "", tags: ["a"], primaryService: "" }
    expect(updateConfig(row.id, 1, patch, "u1")).toBe(2)
    expect(() => updateConfig(row.id, 1, patch, "u1")).toThrow(StaleRevisionError)
  })

  it("shares configRev between settings and publication", () => {
    const { row } = tutorialWithPages(1)
    expect(setStatus(row.id, 1, "published", "u1")).toBe(2)
    expect(() => updateConfig(row.id, 1, { title: "x", description: "", difficulty: "", tags: [], primaryService: "" }, "u1")).toThrow(StaleRevisionError)
  })

  it("records a compose version only for a save that won", () => {
    const { row } = tutorialWithPages(1)
    expect(updateComposeText(row.id, 1, "services: {a: {}}", "u1")).toBe(2)
    expect(() => updateComposeText(row.id, 1, "lost", "u1")).toThrow(StaleRevisionError)
    const revisions = listRevisions(row.id, "compose", null)
    expect(revisions.map((r) => r.rev)).toEqual([2])
    expect(getRevisionContent(row.id, revisions[0]!.id)).toBe("services: {a: {}}")
    expect(revisions[0]!.savedBy).toEqual({ id: "u1", name: "Author" })
  })

  it("names the page in a stale page save", () => {
    const { row, ids } = tutorialWithPages(1)
    const page = getPage(ids[0]!)!
    expect(updatePage(page, 1, { content: "second", title: "Intro" }, "u1")).toBe(2)
    expect(getPage(page.id)).toMatchObject({ content: "second", title: "Intro", rev: 2 })
    try {
      updatePage(page, 1, { content: "stale" }, "u1")
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(StaleRevisionError)
      expect(err).toMatchObject({ doc: "page", pageId: page.id, tutorialId: row.id, yourRev: 1 })
    }
  })

  it("keeps only the newest versions of a document", () => {
    const { row, ids } = tutorialWithPages(1)
    const page = getPage(ids[0]!)!
    const saves = MAX_REVISIONS_PER_DOC + 3
    for (let rev = 1; rev <= saves; rev++) updatePage(page, rev, { content: `v${rev + 1}` }, "u1")
    const kept = listRevisions(row.id, "page", page.id).map((r) => r.rev)
    expect(kept).toHaveLength(MAX_REVISIONS_PER_DOC)
    expect(kept[0]).toBe(saves + 1)
  })

  it("reads a revision only through the tutorial that owns it", () => {
    const a = tutorialWithPages(1)
    const b = tutorialWithPages(1)
    updateComposeText(a.row.id, 1, "secret", "u1")
    const [revision] = listRevisions(a.row.id, "compose", null)
    expect(getRevisionContent(b.row.id, revision!.id)).toBeNull()
  })
})

describe("page list edits", () => {
  it("inserts after a named page and renumbers densely", () => {
    const { row, ids } = tutorialWithPages(3)
    const { page, pagesRev } = createPage(row.id, 1, { afterPageId: ids[0], title: "New" })
    expect(pagesRev).toBe(2)
    expect(page.position).toBe(2)
    expect(order(row.id)).toEqual([ids[0], page.id, ids[1], ids[2]])
    expect(positions(row.id)).toEqual([1, 2, 3, 4])
  })

  it("appends when the page to insert after is unknown", () => {
    const { row, ids } = tutorialWithPages(2)
    const { page } = createPage(row.id, 1, { afterPageId: "gone" })
    expect(order(row.id)).toEqual([...ids, page.id])
  })

  it("deletes a page and closes the gap", () => {
    const { row, ids } = tutorialWithPages(3)
    expect(deletePage(row.id, 1, ids[1]!)).toBe(2)
    expect(order(row.id)).toEqual([ids[0], ids[2]])
    expect(positions(row.id)).toEqual([1, 2])
  })

  it("refuses to delete the last page or an unknown one", () => {
    const { row, ids } = tutorialWithPages(1)
    expect(() => deletePage(row.id, 1, ids[0]!)).toThrow(InvalidOperationError)
    expect(() => deletePage(row.id, 1, "nope")).toThrow(NotFoundError)
    expect(countDbPages(row.id)).toBe(1)
  })

  it("reorders, and rejects a list that is not exactly the pages", () => {
    const { row, ids } = tutorialWithPages(3)
    const reversed = [...ids].reverse()
    expect(reorderPages(row.id, 1, reversed)).toBe(2)
    expect(order(row.id)).toEqual(reversed)
    expect(() => reorderPages(row.id, 2, ids.slice(1))).toThrow(InvalidOperationError)
    expect(() => reorderPages(row.id, 2, [ids[0]!, ids[0]!, ids[1]!])).toThrow(InvalidOperationError)
    expect(() => reorderPages(row.id, 2, [ids[0]!, ids[1]!, "other"])).toThrow(InvalidOperationError)
    expect(order(row.id)).toEqual(reversed)
  })

  it("leaves the pages untouched when the structural revision is stale", () => {
    const { row, ids } = tutorialWithPages(2)
    expect(() => createPage(row.id, 7, {})).toThrow(StaleRevisionError)
    expect(() => deletePage(row.id, 7, ids[0]!)).toThrow(StaleRevisionError)
    expect(() => reorderPages(row.id, 7, [...ids].reverse())).toThrow(StaleRevisionError)
    expect(order(row.id)).toEqual(ids)
  })

  it("numbers pages from 1 for readers whatever the stored positions are", () => {
    const row = insertTutorial({ slug: "gappy" })
    insertPage(row.id, 5, "first")
    insertPage(row.id, 9, "second", "Named")
    expect(toTutorialWithPages(row).pages.map((p) => [p.page, p.content, p.title])).toEqual([
      [1, "first", undefined],
      [2, "second", "Named"],
    ])
  })
})

describe("assets", () => {
  it("stores the size and a hash, and reports usage without the bytes", () => {
    const { row } = tutorialWithPages(1)
    const asset = insertAsset({ tutorialId: row.id, name: "pic.png", contentType: "image/png", data: Buffer.from("hello") })
    expect(asset).toMatchObject({ name: "pic.png", size: 5 })
    expect(asset.sha256).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824")
    insertAsset({ tutorialId: row.id, name: "two.png", contentType: "image/png", data: Buffer.from("abc") })
    expect(assetUsage(row.id)).toEqual({ count: 2, bytes: 8 })
    expect(Object.keys(listDbAssets(row.id)[0]!)).not.toContain("data")
  })
})
