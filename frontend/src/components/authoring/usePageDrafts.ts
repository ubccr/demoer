import { useCallback, useEffect, useRef, useState } from "react"
import { ApiError, apiFetch } from "@/lib/api"
import { isConflict, type ConflictResponse } from "@/types"

export interface PageDraft {
  content: string
  title: string
  /** The revision the draft is based on; a save sends it and gets the next one. */
  rev: number
  dirty: boolean
}

export interface PageConflict {
  pageId: string
  conflict: ConflictResponse
}

/**
 * Unsaved page edits for one tutorial, held above the editor that produced them.
 *
 * Pages used to autosave, and only the open page existed: switching pages
 * unmounted the editor, and an unmount flush is what wrote the text. With
 * saving made explicit that flush had to go, and with it the only thing keeping
 * a draft alive across a page switch. So the drafts live here, keyed by page id,
 * and the editor became a view onto them.
 *
 * Everything is in memory. A draft does not survive a reload, which is why the
 * caller warns before leaving with unsaved work.
 */
export function usePageDrafts(slug: string) {
  const [drafts, setDrafts] = useState<Record<string, PageDraft>>({})
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState<PageConflict | null>(null)
  // Read by save(), which must see the current drafts without being rebuilt —
  // and therefore re-triggering effects — on every keystroke.
  const draftsRef = useRef(drafts)
  draftsRef.current = drafts

  // A different tutorial is a different set of pages.
  useEffect(() => {
    setDrafts({})
    setConflict(null)
  }, [slug])

  /** Seed a draft from the server copy, unless one is already being edited. */
  const seed = useCallback((pageId: string, page: { content: string; title: string; rev: number }) => {
    setDrafts((prev) =>
      prev[pageId] ? prev : { ...prev, [pageId]: { ...page, dirty: false } },
    )
  }, [])

  const edit = useCallback((pageId: string, patch: Partial<Omit<PageDraft, "dirty">>) => {
    setDrafts((prev) => {
      const current = prev[pageId]
      if (!current) return prev
      const next = { ...current, ...patch }
      // Typing the original text back is not a change worth saving.
      const dirty =
        next.content !== current.content || next.title !== current.title
          ? true
          : current.dirty
      return { ...prev, [pageId]: { ...next, dirty } }
    })
  }, [])

  const dirtyIds = Object.keys(drafts).filter((id) => drafts[id]?.dirty)

  /**
   * Save every changed page, oldest edit first.
   *
   * Sequential rather than parallel: each page carries its own revision, and a
   * failure has to stop the run so the author is told which page it was rather
   * than being left to guess which of several requests failed.
   */
  const save = useCallback(async (): Promise<{ saved: number; conflictedPageId?: string }> => {
    const current = draftsRef.current
    const ids = Object.keys(current).filter((id) => current[id]?.dirty)
    if (ids.length === 0) return { saved: 0 }

    setSaving(true)
    let saved = 0
    try {
      for (const id of ids) {
        const draft = draftsRef.current[id]
        if (!draft?.dirty) continue
        try {
          const res = await apiFetch<{ rev: number }>(`/authoring/tutorials/${slug}/pages/${id}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ rev: draft.rev, content: draft.content, title: draft.title }),
          })
          saved++
          setDrafts((prev) => {
            const d = prev[id]
            if (!d) return prev
            // Anything typed while the request was in flight stays dirty.
            const stillDirty = d.content !== draft.content || d.title !== draft.title
            return { ...prev, [id]: { ...d, rev: res.rev, dirty: stillDirty } }
          })
        } catch (err) {
          if (err instanceof ApiError && err.status === 409 && isConflict(err.body)) {
            setConflict({ pageId: id, conflict: err.body })
            return { saved, conflictedPageId: id }
          }
          throw err
        }
      }
      return { saved }
    } finally {
      setSaving(false)
    }
  }, [slug])

  /** Replace the draft with the server's text, abandoning this page's edit. */
  const takeTheirs = useCallback(() => {
    if (!conflict) return
    const { pageId, conflict: body } = conflict
    setDrafts((prev) => {
      const d = prev[pageId]
      if (!d) return prev
      return {
        ...prev,
        [pageId]: {
          content: String(body.current.content ?? ""),
          title: String(body.current.title ?? d.title),
          rev: body.currentRev,
          dirty: false,
        },
      }
    })
    setConflict(null)
  }, [conflict])

  /** Re-base the draft onto the server's revision so the next save overwrites. */
  const keepMine = useCallback(() => {
    if (!conflict) return
    const { pageId, conflict: body } = conflict
    setDrafts((prev) => {
      const d = prev[pageId]
      if (!d) return prev
      return { ...prev, [pageId]: { ...d, rev: body.currentRev, dirty: true } }
    })
    setConflict(null)
  }, [conflict])

  return {
    drafts,
    dirtyIds,
    saving,
    conflict,
    seed,
    edit,
    save,
    takeTheirs,
    keepMine,
    dismissConflict: useCallback(() => setConflict(null), []),
  }
}
