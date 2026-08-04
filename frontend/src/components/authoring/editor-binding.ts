import { useCallback, useEffect, useRef, useState } from "react"
import type { Extension } from "@codemirror/state"
import { ApiError } from "@/lib/api"
import { isConflict, type ConflictResponse } from "@/types"

/**
 * The seam between an editor and whatever owns its text.
 *
 * `CodeMirrorEditor` consumes only this — never a `value`/`onChange` pair. That
 * is what makes collaborative editing a drop-in later: a Yjs binding returns
 * `controlled: false` plus `extensions: [yCollab(ytext, awareness)]`, the CRDT
 * owns the document, and the editor component itself does not change.
 */
export interface EditorBinding {
  /** Extensions to merge into the editor. Empty in revision mode. */
  extensions: Extension[]
  /** Seed document. Only meaningful while `controlled` is true. */
  initialDoc: string
  /** True: the parent owns the text. False: a CRDT does. */
  controlled: boolean
  onLocalChange: (doc: string) => void
  status: SaveStatus
  dirty: boolean
  rev: number
  conflict: ConflictResponse | null
  /**
   * Persist now. `force` sends even when nothing was typed — what a manual Save
   * button means, and the only way a check that runs on save is reachable for a
   * document the author has not edited.
   */
  save: (opts?: { force?: boolean }) => Promise<void>
  /** Re-base on the server's version, discarding local text. */
  takeTheirs: () => void
  /** Re-send local text on top of the server's revision. */
  keepMine: () => Promise<void>
  dismissConflict: () => void
}

export type SaveStatus = "clean" | "editing" | "saving" | "saved" | "conflict" | "error"

/**
 * A binding over text somebody else owns.
 *
 * The editor component takes only an EditorBinding, so a caller that keeps the
 * text elsewhere — the page drafts store, which has to outlive the mounted
 * editor so switching pages does not discard unsaved work — needs this shape
 * without any of the saving. Saving, revisions and conflicts belong to whoever
 * holds the text.
 */
export function useControlledBinding(value: string, onChange: (next: string) => void): EditorBinding {
  const noop = useCallback(() => {}, [])
  const save = useCallback(async () => {}, [])
  return {
    extensions: EMPTY_EXTENSIONS,
    initialDoc: value,
    controlled: true,
    onLocalChange: onChange,
    status: "clean",
    dirty: false,
    rev: 0,
    conflict: null,
    save,
    takeTheirs: noop,
    keepMine: save,
    dismissConflict: noop,
  }
}

// Stable identity: CodeMirrorEditor memoises on `binding.extensions`, and a new
// array each render would rebuild the editor, losing the selection and undo.
const EMPTY_EXTENSIONS: Extension[] = []

export interface RevisionBindingOptions {
  /** Stable identity for this document; changing it resets the binding. */
  docKey: string
  initialDoc: string
  initialRev: number
  /** Persist `doc` at `rev`. Resolves with the new revision. */
  save: (doc: string, rev: number) => Promise<number>
  /** Pull the current text out of a conflict body. */
  readConflictDoc: (current: Record<string, unknown>) => string
  autosaveMs?: number
}

const DEFAULT_AUTOSAVE_MS = 1500

/**
 * Optimistic concurrency binding: local text plus the revision it was based on.
 *
 * Saves are debounced and serialised through a single promise chain per
 * document — two debounced saves racing each other would otherwise conflict
 * with themselves, which is both confusing and entirely self-inflicted.
 */
export function useRevisionBinding(opts: RevisionBindingOptions): EditorBinding {
  const { docKey, initialDoc, initialRev, save: persist, readConflictDoc } = opts
  const autosaveMs = opts.autosaveMs ?? DEFAULT_AUTOSAVE_MS

  const [doc, setDoc] = useState(initialDoc)
  const [rev, setRev] = useState(initialRev)
  const [status, setStatus] = useState<SaveStatus>("clean")
  const [conflict, setConflict] = useState<ConflictResponse | null>(null)

  // Refs mirror state so the debounce timer and the save chain read current
  // values without being re-created on every keystroke.
  const docRef = useRef(doc)
  const revRef = useRef(rev)
  const dirtyRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chainRef = useRef<Promise<unknown>>(Promise.resolve())

  // A different document means a different editor: reset everything.
  useEffect(() => {
    setDoc(initialDoc)
    setRev(initialRev)
    setStatus("clean")
    setConflict(null)
    docRef.current = initialDoc
    revRef.current = initialRev
    dirtyRef.current = false
    if (timerRef.current) clearTimeout(timerRef.current)
    // initialDoc/initialRev intentionally excluded: this must fire on identity
    // change only, not when the parent re-renders with an equal string.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey])

  const runSave = useCallback(
    (text: string, force = false) => {
      const task = async () => {
        if (!dirtyRef.current && !force) return
        setStatus("saving")
        try {
          const next = await persist(text, revRef.current)
          revRef.current = next
          setRev(next)
          // Only clean if nothing was typed while the request was in flight.
          if (docRef.current === text) {
            dirtyRef.current = false
            setStatus("saved")
          }
        } catch (err) {
          if (err instanceof ApiError && err.status === 409 && isConflict(err.body)) {
            setConflict(err.body)
            setStatus("conflict")
            return
          }
          setStatus("error")
        }
      }
      chainRef.current = chainRef.current.then(task, task)
      return chainRef.current
    },
    [persist],
  )

  const onLocalChange = useCallback(
    (next: string) => {
      docRef.current = next
      setDoc(next)
      dirtyRef.current = true
      setStatus((s) => (s === "conflict" ? s : "editing"))
      if (timerRef.current) clearTimeout(timerRef.current)
      // A non-positive interval means the document is saved explicitly, by a
      // button. Scheduling a 0ms timer instead — which is what `0 ?? default`
      // used to produce — turned every keystroke in the compose editor into a
      // POST to a route that allows 30 a minute.
      if (autosaveMs > 0) {
        timerRef.current = setTimeout(() => runSave(docRef.current), autosaveMs)
      }
    },
    [autosaveMs, runSave],
  )

  const save = useCallback(
    async (opts?: { force?: boolean }) => {
      if (timerRef.current) clearTimeout(timerRef.current)
      await runSave(docRef.current, opts?.force ?? false)
    },
    [runSave],
  )

  const takeTheirs = useCallback(() => {
    if (!conflict) return
    const theirs = readConflictDoc(conflict.current)
    docRef.current = theirs
    revRef.current = conflict.currentRev
    dirtyRef.current = false
    setDoc(theirs)
    setRev(conflict.currentRev)
    setConflict(null)
    setStatus("clean")
  }, [conflict, readConflictDoc])

  const keepMine = useCallback(async () => {
    if (!conflict) return
    // Re-base onto their revision and re-send our text: a deliberate overwrite.
    revRef.current = conflict.currentRev
    setRev(conflict.currentRev)
    dirtyRef.current = true
    setConflict(null)
    await runSave(docRef.current)
  }, [conflict, runSave])

  const dismissConflict = useCallback(() => setConflict(null), [])

  // Flush on unmount so navigating away does not silently drop an edit.
  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      if (dirtyRef.current) void runSave(docRef.current)
    }
  }, [runSave])

  return {
    extensions: [],
    initialDoc: doc,
    controlled: true,
    onLocalChange,
    status,
    dirty: dirtyRef.current,
    rev,
    conflict,
    save,
    takeTheirs,
    keepMine,
    dismissConflict,
  }
}
