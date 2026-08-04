import type { Diagnostic, LintSource } from "@codemirror/lint"

/**
 * Author-time checks for tutorial markdown.
 *
 * Regex over the raw document rather than a remark AST: the mistakes worth
 * catching are all lexical, and working on raw text means positions come for
 * free and a half-typed document never throws.
 */

export interface MarkdownLintContext {
  /** Asset names available to this tutorial, for resolving image references. */
  assetNames: string[]
  /** How many pages exist, for validating internal page links. */
  pageCount: number
}

// ![alt](target) — the target stops at whitespace so `![](a.png "title")` works.
const IMAGE_RE = /!\[[^\]]*\]\(\s*([^)\s]+)/g
const LINK_RE = /(?<!!)\[[^\]]*\]\(\s*([^)\s]+)/g
const HTML_TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*)?>/g

// Tags that are really markdown or autolinks rather than HTML the author meant.
const IGNORED_TAGS = new Set(["br", "!--"])

function hasScheme(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(url)
}

function isAbsolute(url: string): boolean {
  return url.startsWith("/")
}

export function createMarkdownLinter(getContext: () => MarkdownLintContext): LintSource {
  return (view) => {
    const text = view.state.doc.toString()
    const { assetNames, pageCount } = getContext()
    const assets = new Set(assetNames)
    const out: Diagnostic[] = []

    for (const m of text.matchAll(IMAGE_RE)) {
      const target = m[1] ?? ""
      const from = m.index + m[0].length - target.length
      const to = from + target.length
      if (hasScheme(target)) continue

      if (isAbsolute(target) || target.startsWith("../")) {
        out.push({
          from,
          to,
          severity: "warning",
          message:
            "Image paths are resolved against this tutorial's uploaded images. An absolute or parent path will not load.",
        })
        continue
      }
      const name = target.replace(/^\.\//, "")
      if (!assets.has(name)) {
        out.push({
          from,
          to,
          severity: "error",
          message: `No image named "${name}" is attached to this tutorial. Upload it, or correct the name.`,
        })
      }
    }

    for (const m of text.matchAll(LINK_RE)) {
      const target = m[1] ?? ""
      if (hasScheme(target) || target.startsWith("#")) continue
      const from = m.index + m[0].length - target.length
      const to = from + target.length

      // Links to other pages, written either as ?page=N or as a legacy N.md.
      const pageParam = /[?&]page=(\d+)/.exec(target)
      const mdFile = /^\.?\/?(\d+)\.md$/.exec(target)
      const n = Number(pageParam?.[1] ?? mdFile?.[1])
      if (Number.isInteger(n)) {
        if (n < 1 || n > pageCount) {
          out.push({
            from,
            to,
            severity: "warning",
            message: `This tutorial has ${pageCount} page${pageCount === 1 ? "" : "s"}, so page ${n} does not exist.`,
          })
        }
        continue
      }
      if (!isAbsolute(target)) {
        out.push({
          from,
          to,
          severity: "warning",
          message: "Relative links are resolved against the reader's URL and usually will not work. Use a full URL or ?page=N.",
        })
      }
    }

    for (const m of text.matchAll(HTML_TAG_RE)) {
      const tag = (m[2] ?? "").toLowerCase()
      if (IGNORED_TAGS.has(tag)) continue
      // Only the opening tag is reported: <div>x</div> is one mistake, and
      // flagging the closing tag as well just doubles the noise.
      if (m[1] === "/") continue
      out.push({
        from: m.index,
        to: m.index + m[0].length,
        severity: "warning",
        // Authors hit this on day one, so the message says what to do instead
        // rather than just reporting the fact.
        message:
          "Raw HTML is not rendered — it appears as literal text. Use markdown instead.",
      })
    }

    return out
  }
}
