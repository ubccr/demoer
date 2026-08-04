import { useCallback, useEffect, useRef, useState } from "react"
import { MarkdownView } from "@/components/MarkdownView"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

// Sibling documents that are not bundled still have to go somewhere. This is the
// one place a github.com URL belongs: the guides themselves are served from the
// binary, and only their links to DESIGN.md and README.md still point outward.
const REPO_BLOB = "https://github.com/ubccr/demoer/blob/main"

export type DocId = "writing-tutorials" | "secure-tutorials"

/**
 * The author-facing documentation, bundled at build time.
 *
 * Each entry's `load` is a distinct literal `import()` so Rollup can give each
 * document its own chunk — a reader who opens one does not download the other.
 * `file` is what the markdown's own cross-links are matched against, which is
 * what turns "read the security guide" inside one document into a tab switch
 * rather than a trip to GitHub.
 */
const DOCS: Record<
  DocId,
  { title: string; tab: string; blurb: string; file: string; load: () => Promise<{ default: string }> }
> = {
  "writing-tutorials": {
    title: "Writing tutorials",
    tab: "Writing tutorials",
    blurb:
      "How a tutorial is put together: pages, settings, images, and the compose file — in the browser or on disk.",
    file: "WRITING-TUTORIALS.md",
    load: () => import("@docs/WRITING-TUTORIALS.md?raw"),
  },
  "secure-tutorials": {
    title: "Writing secure tutorials",
    tab: "Security",
    blurb:
      "A compose file decides what runs on this host. These are the rules that keep one learner away from another, and away from the machine.",
    file: "SECURE-TUTORIALS.md",
    load: () => import("@docs/SECURE-TUTORIALS.md?raw"),
  },
}

const DOC_IDS = Object.keys(DOCS) as DocId[]

/** `## 7. Let Docker choose host ports` -> "7". Null for unnumbered headings. */
function sectionNumber(text: string): string | null {
  return /^\s*(\d+)\s*\./.exec(text)?.[1] ?? null
}

/** `The compose editor` -> `the-compose-editor`. */
export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

function textOf(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(textOf).join("")
  if (node && typeof node === "object" && "props" in node) {
    return textOf((node as { props: { children?: unknown } }).props.children)
  }
  return ""
}

/**
 * Find the heading a `section` refers to. Accepts either a number, which is how
 * lint findings cite the security guide's numbered sections, or a heading slug,
 * so the unnumbered guide can be deep-linked the same way.
 */
function findHeading(container: HTMLElement, section: string): Element | null {
  for (const h of container.querySelectorAll("h2, h3")) {
    const text = h.textContent ?? ""
    if (sectionNumber(text) === section || slugifyHeading(text) === section) return h
  }
  return null
}

/**
 * The bundled author documentation, shown in place rather than on GitHub.
 *
 * `doc` and `section` are the entry point: a lint finding opens the security
 * guide at the rule that fired, so the reason a check exists is one click from
 * the check itself. Both are re-applied whenever the dialog opens, so reopening
 * the same finding lands in the same place after the reader has browsed away.
 */
export function DocsDialog({
  open,
  doc,
  section,
  onOpenChange,
}: {
  open: boolean
  doc: DocId
  section: string | null
  onOpenChange: (open: boolean) => void
}) {
  const [active, setActive] = useState<DocId>(doc)
  const [target, setTarget] = useState<string | null>(section)
  const [loaded, setLoaded] = useState<Partial<Record<DocId, string>>>({})
  const [failed, setFailed] = useState<Partial<Record<DocId, true>>>({})
  const scrollRef = useRef<HTMLDivElement>(null)

  // Opening is what re-applies the caller's request; browsing inside the dialog
  // is free to diverge from it until the next open.
  useEffect(() => {
    if (!open) return
    setActive(doc)
    setTarget(section)
  }, [open, doc, section])

  // Fetch on demand, then keep it. Nothing invalidates a build-time constant.
  useEffect(() => {
    if (!open || loaded[active] !== undefined || failed[active]) return
    let live = true
    DOCS[active]
      .load()
      .then((m) => live && setLoaded((prev) => ({ ...prev, [active]: m.default })))
      .catch(() => live && setFailed((prev) => ({ ...prev, [active]: true })))
    return () => {
      live = false
    }
  }, [open, active, loaded, failed])

  const md = loaded[active]

  // Scroll once the markdown is in the DOM. Depends on the document as well as
  // the target, since switching tabs must return to the top.
  useEffect(() => {
    if (!open || md === undefined) return
    const container = scrollRef.current
    if (!container) return
    const heading = target ? findHeading(container, target) : null
    // A finding may cite a section this build does not have, if the rules and
    // the prose ever drift. Falling back to the top beats scrolling nowhere.
    if (heading) heading.scrollIntoView({ block: "start" })
    else container.scrollTop = 0
  }, [open, md, active, target])

  const switchTo = useCallback((id: DocId) => {
    setActive(id)
    setTarget(null)
  }, [])

  const meta = DOCS[active]

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[85vh] max-h-[85vh] w-full flex-col gap-0 p-0 sm:max-w-3xl">
        <DialogHeader className="border-b border-border p-4 pr-12">
          <DialogTitle>{meta.title}</DialogTitle>
          <DialogDescription>{meta.blurb}</DialogDescription>
          {/* Deliberately toggle buttons rather than role="tab": a real tablist
              owes the reader arrow-key navigation, and these do not implement
              it. aria-pressed says what is true without overclaiming. */}
          <div className="mt-1 flex gap-1">
            {DOC_IDS.map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === active}
                onClick={() => switchTo(id)}
                className={cn(
                  "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  id === active
                    ? "bg-secondary text-secondary-foreground"
                    : "text-muted-foreground hover:bg-secondary/50",
                )}
              >
                {DOCS[id].tab}
              </button>
            ))}
          </div>
        </DialogHeader>

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto p-4">
          {failed[active] ? (
            <p className="text-sm text-muted-foreground">
              This document could not be loaded.{" "}
              <a
                href={`${REPO_BLOB}/docs/${meta.file}`}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                Read it on GitHub
              </a>
              .
            </p>
          ) : md === undefined ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner /> Loading…
            </p>
          ) : (
            <MarkdownView
              className="prose prose-sm dark:prose-invert max-w-none"
              components={{
                h2: ({ node: _node, children, ...props }) => (
                  <h2 id={slugifyHeading(textOf(children))} className="scroll-mt-2" {...props}>
                    {children}
                  </h2>
                ),
                h3: ({ node: _node, children, ...props }) => (
                  <h3 id={slugifyHeading(textOf(children))} className="scroll-mt-2" {...props}>
                    {children}
                  </h3>
                ),
                a: ({ node: _node, href, children, ...props }) => {
                  const relative =
                    typeof href === "string" &&
                    !/^[a-z][a-z0-9+.-]*:/i.test(href) &&
                    !href.startsWith("#")

                  // A link to the other bundled document switches tabs instead
                  // of leaving the app.
                  const sibling =
                    relative && DOC_IDS.find((id) => DOCS[id].file === href?.replace(/^\.\//, ""))
                  if (sibling) {
                    return (
                      <button
                        type="button"
                        onClick={() => switchTo(sibling)}
                        className="cursor-pointer underline"
                      >
                        {children}
                      </button>
                    )
                  }

                  // Anything else relative points at a document that is not
                  // bundled; it would resolve against the SPA route and 404.
                  return (
                    <a
                      href={relative ? `${REPO_BLOB}/docs/${href}`.replace("/docs/../", "/") : href}
                      target={relative ? "_blank" : undefined}
                      rel={relative ? "noopener noreferrer" : undefined}
                      {...props}
                    >
                      {children}
                    </a>
                  )
                },
              }}
            >
              {md}
            </MarkdownView>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
