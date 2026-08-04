import { describe, it, expect } from "vitest"
import { EditorState } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import type { Diagnostic } from "@codemirror/lint"
import { createMarkdownLinter } from "./markdown-lint"

// The linter only reads view.state.doc, so a bare state stands in for a full
// EditorView and no DOM is needed.
function lint(doc: string, assetNames = ["diagram.png"], pageCount = 2): Diagnostic[] {
  const source = createMarkdownLinter(() => ({ assetNames, pageCount }))
  const state = EditorState.create({ doc })
  return source({ state } as EditorView) as Diagnostic[]
}

describe("markdown lint", () => {
  it("accepts an image that matches an uploaded asset", () => {
    expect(lint("![ok](diagram.png)")).toHaveLength(0)
  })

  it("accepts a ./-prefixed asset name", () => {
    expect(lint("![ok](./diagram.png)")).toHaveLength(0)
  })

  it("flags an image with no matching asset", () => {
    const [d] = lint("![x](missing.png)")
    expect(d?.severity).toBe("error")
    expect(d?.message).toContain("missing.png")
  })

  it("ignores remote images", () => {
    expect(lint("![x](https://example.com/a.png)")).toHaveLength(0)
  })

  it("warns on absolute and parent image paths", () => {
    expect(lint("![x](/static/a.png)")[0]?.severity).toBe("warning")
    expect(lint("![x](../a.png)")[0]?.severity).toBe("warning")
  })

  it("warns when a page link points past the last page", () => {
    expect(lint("[go](?page=9)")[0]?.message).toContain("page 9 does not exist")
    expect(lint("[go](?page=2)")).toHaveLength(0)
  })

  it("understands legacy N.md page links", () => {
    expect(lint("[go](./3.md)")[0]?.message).toContain("page 3 does not exist")
    expect(lint("[go](./1.md)")).toHaveLength(0)
  })

  it("ignores external links", () => {
    expect(lint("[x](https://example.com)")).toHaveLength(0)
  })

  it("reports raw HTML once per element, not once per tag", () => {
    const found = lint("<div>raw</div>")
    expect(found).toHaveLength(1)
    expect(found[0]?.message).toContain("not rendered")
  })

  it("does not flag <br>", () => {
    expect(lint("line<br>break")).toHaveLength(0)
  })

  it("reports positions that map back to the right line", () => {
    const doc = "# Title\n\n![x](missing.png)\n"
    const state = EditorState.create({ doc })
    const [d] = lint(doc)
    expect(state.doc.lineAt(d!.from).number).toBe(3)
  })
})
