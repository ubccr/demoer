import { useCallback, useRef, useState } from "react"
import { ApiError } from "@/lib/api"
import { isConflict, type ConflictResponse } from "@/types"

export type SaveStatus = "clean" | "editing" | "saving" | "saved" | "conflict" | "error"

export interface RevisionBindingOptions {
  initialDoc: string
  initialRev: number
  /** Persist `doc` at `rev`. Resolves with the new revision. */
  save: (doc: string, rev: number) => Promise<number>
  /** Pull the current text out of a conflict body. */
  readConflictDoc: (current: Record<string, unknown>) => string
}

/** Holds one revision-guarded document that is saved only on request. Saves are serialised through one promise chain, or two quick saves would conflict with each other. Remount it (with a `key`) to bind a different document. */
export function useRevisionBinding(opts: RevisionBindingOptions) {
  const [doc, setDoc] = useState(opts.initialDoc)
  const [status, setStatus] = useState<SaveStatus>("clean")
  const [conflict, setConflict] = useState<ConflictResponse | null>(null)

  const docRef = useRef(doc)
  const revRef = useRef(opts.initialRev)
  const dirtyRef = useRef(false)
  const chainRef = useRef<Promise<unknown>>(Promise.resolve())
  const optsRef = useRef(opts)
  optsRef.current = opts

  const runSave = useCallback((force: boolean) => {
    const task = async () => {
      if (!dirtyRef.current && !force) return
      const text = docRef.current
      setStatus("saving")
      try {
        revRef.current = await optsRef.current.save(text, revRef.current)
        // Only clean if nothing was typed while the request was in flight.
        if (docRef.current === text) {
          dirtyRef.current = false
          setStatus("saved")
        } else {
          setStatus("editing")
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
    return chainRef.current.then(() => {})
  }, [])

  const onChange = useCallback((next: string) => {
    docRef.current = next
    dirtyRef.current = true
    setDoc(next)
    setStatus((s) => (s === "conflict" || s === "saving" ? s : "editing"))
  }, [])

  /** `force` sends even when nothing was typed: the only way to reach a check that runs on save for an untouched document. */
  const save = useCallback((o?: { force?: boolean }) => runSave(o?.force ?? false), [runSave])

  /** Re-base on the server's version, discarding local text. */
  const takeTheirs = useCallback(() => {
    if (!conflict) return
    const theirs = optsRef.current.readConflictDoc(conflict.current)
    docRef.current = theirs
    revRef.current = conflict.currentRev
    dirtyRef.current = false
    setDoc(theirs)
    setConflict(null)
    setStatus("clean")
  }, [conflict])

  /** Re-send local text on top of the server's revision: a deliberate overwrite. */
  const keepMine = useCallback(async () => {
    if (!conflict) return
    revRef.current = conflict.currentRev
    setConflict(null)
    await runSave(true)
  }, [conflict, runSave])

  const dismissConflict = useCallback(() => setConflict(null), [])

  return {
    doc,
    onChange,
    status,
    /** Local text the server does not have. */
    dirty: status !== "clean" && status !== "saved",
    conflict,
    save,
    takeTheirs,
    keepMine,
    dismissConflict,
  }
}
