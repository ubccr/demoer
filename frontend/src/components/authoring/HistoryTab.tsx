import { useCallback, useEffect, useState } from "react"
import { apiFetch } from "@/lib/api"
import type { AuthoringDetail, RevisionList, RevisionSummary } from "@/types"
import { DiffView } from "./DiffView"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"
import { FileTextIcon, ContainerIcon } from "lucide-react"

/** Which document the history is being read for. */
type DocRef = { kind: "compose" } | { kind: "page"; pageId: string }

function docKey(doc: DocRef): string {
  return doc.kind === "compose" ? "compose" : `page:${doc.pageId}`
}

function query(doc: DocRef): string {
  return doc.kind === "compose" ? "doc=compose" : `doc=page&pageId=${doc.pageId}`
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1048576).toFixed(1)} MB`
}

/** "3 minutes ago", falling back to a date once that stops being useful. */
function ago(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)} minute${Math.floor(s / 60) === 1 ? "" : "s"} ago`
  if (s < 86400) return `${Math.floor(s / 3600)} hour${Math.floor(s / 3600) === 1 ? "" : "s"} ago`
  if (s < 604800) return `${Math.floor(s / 86400)} day${Math.floor(s / 86400) === 1 ? "" : "s"} ago`
  return new Date(ms).toLocaleDateString()
}

export function HistoryTab({ slug, detail }: { slug: string; detail: AuthoringDetail }) {
  const [doc, setDoc] = useState<DocRef>(() =>
    detail.pages[0] ? { kind: "page", pageId: detail.pages[0].id } : { kind: "compose" },
  )
  const [list, setList] = useState<RevisionList | null>(null)
  const [selected, setSelected] = useState<RevisionSummary | null>(null)
  const [texts, setTexts] = useState<{ older: string; newer: string } | null>(null)
  const [loadingDiff, setLoadingDiff] = useState(false)

  const key = docKey(doc)

  useEffect(() => {
    setList(null)
    setSelected(null)
    setTexts(null)
    let cancelled = false
    apiFetch<RevisionList>(`/authoring/tutorials/${slug}/history?${query(doc)}`)
      .then((r) => !cancelled && setList(r))
      .catch(() => !cancelled && setList({ kept: 0, revisions: [] }))
    return () => {
      cancelled = true
    }
    // `key` identifies the document; `doc` is a fresh object every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, key])

  /**
   * Show what a version changed, by diffing it against the one saved before it.
   *
   * Against its predecessor rather than against the current text: the question
   * a history list answers is "what did this save do", and the newest entry is
   * the current text, which would otherwise always diff against itself.
   */
  const open = useCallback(
    async (rev: RevisionSummary) => {
      if (!list) return
      const i = list.revisions.findIndex((r) => r.id === rev.id)
      const previous = list.revisions[i + 1] ?? null
      setSelected(rev)
      setLoadingDiff(true)
      try {
        const [newer, older] = await Promise.all([
          apiFetch<{ content: string }>(`/authoring/tutorials/${slug}/history/${rev.id}`),
          previous
            ? apiFetch<{ content: string }>(`/authoring/tutorials/${slug}/history/${previous.id}`)
            : Promise.resolve({ content: "" }),
        ])
        setTexts({ older: older.content, newer: newer.content })
      } catch {
        setTexts(null)
      } finally {
        setLoadingDiff(false)
      }
    },
    [slug, list],
  )

  const language = doc.kind === "compose" ? "yaml" : "markdown"

  return (
    <div className="flex h-full min-h-0">
      {/* Which document */}
      <nav className="w-56 shrink-0 overflow-y-auto border-r border-border p-2">
        <p className="px-2 py-1 text-xs font-medium text-muted-foreground">Document</p>
        <button
          type="button"
          onClick={() => setDoc({ kind: "compose" })}
          className={cn(
            "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm",
            doc.kind === "compose" ? "bg-secondary" : "hover:bg-secondary/50",
          )}
        >
          <ContainerIcon className="size-3.5 shrink-0 text-muted-foreground" />
          Compose file
        </button>
        {detail.pages.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setDoc({ kind: "page", pageId: p.id })}
            className={cn(
              "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm",
              doc.kind === "page" && doc.pageId === p.id ? "bg-secondary" : "hover:bg-secondary/50",
            )}
          >
            <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{p.title || `Page ${p.position}`}</span>
          </button>
        ))}
      </nav>

      {/* Versions */}
      <div className="w-72 shrink-0 overflow-y-auto border-r border-border">
        {list === null ? (
          <div className="flex items-center justify-center p-6">
            <Spinner className="size-4" />
          </div>
        ) : list.revisions.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            No saved versions yet. One is recorded each time this document is saved.
          </p>
        ) : (
          <>
            <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
              The last {list.kept} versions are kept. Older ones are discarded.
            </p>
            <ul className="divide-y divide-border">
              {list.revisions.map((r, i) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => void open(r)}
                    className={cn(
                      "w-full cursor-pointer px-4 py-3 text-left hover:bg-secondary/50",
                      selected?.id === r.id && "bg-secondary",
                    )}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-medium">Version {r.rev}</span>
                      {i === 0 && <span className="text-xs text-muted-foreground">current</span>}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {r.savedBy?.name || "Unknown"} · {ago(r.createdAt)}
                    </p>
                    <p className="text-xs text-muted-foreground">{formatBytes(r.bytes)}</p>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {/* The diff */}
      <div className="min-w-0 flex-1 overflow-auto">
        {selected === null ? (
          <p className="p-6 text-sm text-muted-foreground">
            Choose a version to see what it changed.
          </p>
        ) : loadingDiff ? (
          <div className="flex items-center justify-center p-6">
            <Spinner className="size-4" />
          </div>
        ) : texts === null ? (
          <p className="p-6 text-sm text-muted-foreground">That version could not be loaded.</p>
        ) : (
          <div>
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2">
              <p className="text-sm">
                What version {selected.rev} changed
                <span className="text-muted-foreground">
                  {" · "}
                  {selected.savedBy?.name || "Unknown"} · {ago(selected.createdAt)}
                </span>
              </p>
              <Button variant="ghost" size="sm" onClick={() => setSelected(null)}>
                Close
              </Button>
            </div>
            <DiffView
              original={texts.older}
              current={texts.newer}
              language={language}
              ariaLabel={`Changes made in version ${selected.rev}`}
            />
          </div>
        )}
      </div>
    </div>
  )
}
