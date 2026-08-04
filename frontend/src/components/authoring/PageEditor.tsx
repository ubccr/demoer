import { useCallback, useEffect, useMemo, useState } from "react"
import { apiFetch } from "@/lib/api"
import type { AuthoringPageDoc } from "@/types"
import { MarkdownView } from "@/components/MarkdownView"
import { CodeMirrorEditor } from "./CodeMirrorEditor"
import { useControlledBinding } from "./editor-binding"
import { createMarkdownLinter } from "@/lib/markdown-lint"
import type { PageDraft } from "./usePageDrafts"
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@/components/ui/resizable"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { EyeIcon, EyeOffIcon } from "lucide-react"

/**
 * The editor for one page.
 *
 * It owns no text. The draft lives in usePageDrafts, above the mount, because
 * saving is explicit now and an author who switches pages before pressing Save
 * must not lose what they typed. This component fetches a page the first time
 * it is opened, hands the text to the store, and from then on is a view.
 */
export function PageEditor({
  slug,
  pageId,
  draft,
  onSeed,
  onEdit,
  assetNames,
  pageCount,
  position,
}: {
  slug: string
  pageId: string
  /** Undefined until the page has been fetched once. */
  draft: PageDraft | undefined
  onSeed: (pageId: string, page: { content: string; title: string; rev: number }) => void
  onEdit: (pageId: string, patch: Partial<Omit<PageDraft, "dirty">>) => void
  assetNames: string[]
  pageCount: number
  position: number
}) {
  const [showPreview, setShowPreview] = useState(true)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (draft) return
    let cancelled = false
    setFailed(false)
    apiFetch<AuthoringPageDoc>(`/authoring/tutorials/${slug}/pages/${pageId}`)
      .then((d) => !cancelled && onSeed(pageId, { content: d.content, title: d.title, rev: d.rev }))
      .catch(() => !cancelled && setFailed(true))
    return () => {
      cancelled = true
    }
    // `draft` is deliberately excluded: this must run when the page changes, not
    // when its text does, or every keystroke would re-request the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, pageId, onSeed])

  const onChange = useCallback((next: string) => onEdit(pageId, { content: next }), [onEdit, pageId])
  const binding = useControlledBinding(draft?.content ?? "", onChange)

  // Rebuilt whenever the asset list or page count changes so the linter always
  // validates against the tutorial's current state.
  const lintSources = useMemo(
    () => [createMarkdownLinter(() => ({ assetNames, pageCount }))],
    [assetNames, pageCount],
  )

  if (failed) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-sm text-muted-foreground">This page could not be loaded.</p>
      </div>
    )
  }
  if (!draft) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-5" />
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2">
        <Input
          value={draft.title}
          onChange={(e) => onEdit(pageId, { title: e.target.value })}
          placeholder={`Page ${position}`}
          aria-label="Page title"
          className="h-8 max-w-xs border-transparent bg-transparent px-2 font-medium shadow-none hover:border-border focus-visible:border-border"
        />
        <div className="ml-auto flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShowPreview((v) => !v)}
            aria-label={showPreview ? "Hide preview" : "Show preview"}
          >
            {showPreview ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
            Preview
          </Button>
        </div>
      </div>

      <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
        <ResizablePanel id="editor" defaultSize={showPreview ? 50 : 100} minSize={25}>
          {/* Keyed on the page so switching pages gives CodeMirror a fresh
              document rather than a mutated one, which would otherwise carry
              the previous page's undo history. */}
          <CodeMirrorEditor
            key={pageId}
            binding={binding}
            language="markdown"
            lintSources={lintSources}
            ariaLabel="Page content"
          />
        </ResizablePanel>
        {showPreview && (
          <>
            <ResizableHandle />
            <ResizablePanel id="preview" defaultSize={50} minSize={20}>
              <div className="h-full overflow-y-auto p-6">
                {/* The learner's renderer, so the preview cannot drift from it. */}
                <MarkdownView slug={slug}>{draft.content}</MarkdownView>
              </div>
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
    </div>
  )
}
