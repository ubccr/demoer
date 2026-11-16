import { describe, it, expect } from "vitest"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { importContent, parseImportArgs } from "../src/tutorials/tutorial-import.js"
import { getDbTutorialBySlug, listDbPages } from "../src/tutorials/tutorial-store.js"

function writeConfig(slug: string, yaml: string): void {
  const dir = join(process.env.CONTENT_DIR!, slug)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "config.yml"), yaml)
}

describe("parseImportArgs", () => {
  it("reads every option", () => {
    expect(parseImportArgs(["--slug", "a", "--dry-run", "--overwrite", "--publish"])).toEqual({
      slug: "a",
      dryRun: true,
      overwrite: true,
      publish: true,
    })
    expect(parseImportArgs(["--slug=b"]).slug).toBe("b")
  })

  /** Regression: a trailing `--slug` was read as "no slug", so `--overwrite --slug` replaced every tutorial. */
  it.each([[["--overwrite", "--slug"]], [["--slug="]], [["--slug", "--overwrite"]], [["--nope"]]])("refuses %j", (argv) => {
    expect(() => parseImportArgs(argv)).toThrow()
  })
})

describe("importContent", () => {
  it("imports a disk tutorial as a draft", () => {
    expect(importContent({ slug: "disk-one" })).toMatchObject([{ action: "imported", pages: 2 }])
    expect(getDbTutorialBySlug("disk-one")).toMatchObject({ status: "draft", title: "Disk One", tags: ["disk"] })
  })

  it("skips a tutorial that is already in the database unless told to overwrite", () => {
    expect(importContent({ slug: "disk-one" })[0]?.action).toBe("skipped-existing")
  })

  it("keeps a replaced tutorial published", () => {
    importContent({ slug: "disk-two", publish: true })
    expect(importContent({ slug: "disk-two", overwrite: true })[0]?.action).toBe("replaced")
    const row = getDbTutorialBySlug("disk-two")!
    expect(row.status).toBe("published")
    expect(listDbPages(row.id)).toHaveLength(2)
  })

  it("changes nothing on a dry run", () => {
    writeConfig("dry", "title: Dry\n")
    expect(importContent({ slug: "dry", dryRun: true })[0]?.action).toBe("imported")
    expect(getDbTutorialBySlug("dry")).toBeFalsy()
  })

  it.each([
    ["tags-not-a-list", "title: T\ntags: nope\n"],
    ["bad-difficulty", "title: T\ndifficulty: expert\n"],
    ["numeric-title", "title: 2024\n"],
  ])("refuses a config.yml the settings form would refuse: %s", (slug, yaml) => {
    writeConfig(slug, yaml)
    const [result] = importContent({ slug })
    expect(result).toMatchObject({ action: "skipped-invalid" })
    expect(result?.note).toContain("config.yml")
    expect(getDbTutorialBySlug(slug)).toBeFalsy()
  })

  it("uses the slug when config.yml has no title", () => {
    writeConfig("untitled", "description: Nothing else\n")
    importContent({ slug: "untitled" })
    expect(getDbTutorialBySlug("untitled")?.title).toBe("untitled")
  })
})
