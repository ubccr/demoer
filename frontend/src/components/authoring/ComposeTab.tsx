import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import type { Extension } from "@codemirror/state"
import { ApiError, apiFetch, apiPost } from "@/lib/api"
import { isLintBlock, type ComposeDoc, type LintFinding } from "@/types"
import { CodeMirrorEditor } from "./CodeMirrorEditor"
import { ConflictDialog } from "./ConflictDialog"
import { LintBlockDialog } from "./LintBlockDialog"
import { useRevisionBinding } from "./editor-binding"
import { LintPanel } from "./LintPanel"
import { Button } from "@/components/ui/button"
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert"
import { Spinner } from "@/components/ui/spinner"
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@/components/ui/resizable"
import { LockIcon, UsersIcon } from "lucide-react"

export function ComposeTab({ slug }: { slug: string }) {
  const [doc, setDoc] = useState<ComposeDoc | null>(null)

  const load = useCallback(
    () =>
      apiFetch<ComposeDoc>(`/authoring/tutorials/${slug}/compose`)
        .then(setDoc)
        .catch(() => {}),
    [slug],
  )
  useEffect(() => {
    setDoc(null)
    void load()
  }, [load])

  if (!doc) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-5" />
      </div>
    )
  }
  return <LoadedComposeTab key={slug} slug={slug} doc={doc} reload={load} />
}

function LoadedComposeTab({
  slug,
  doc,
  reload,
}: {
  slug: string
  doc: ComposeDoc
  reload: () => Promise<void>
}) {
  const [schemaExt, setSchemaExt] = useState<Extension[]>([])
  const [lint, setLint] = useState(doc.lint)
  const [blocked, setBlocked] = useState<{
    findings: LintFinding[]
    canOverride: boolean
  } | null>(null)

  // About 75 KB, so it is loaded when this tab opens instead of shipped in the entry bundle.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const [{ default: schema }, mod] = await Promise.all([
        import("@/lib/schemas/compose-spec.json"),
        import("codemirror-json-schema/yaml"),
      ])
      if (cancelled) return
      try {
        setSchemaExt(mod.yamlSchema(schema as object) as Extension[])
      } catch {
        // The schema is a convenience; losing it must not break the editor.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // A ref, not state: the save that follows in the same tick must read it, and it must not cause a render.
  const acknowledgeRef = useRef<string[] | null>(null)

  const persist = useCallback(
    async (text: string, rev: number): Promise<number> => {
      const acknowledge = acknowledgeRef.current
      acknowledgeRef.current = null
      try {
        const res = await apiPost<{ rev: number; lint: LintFinding[] }>(`/authoring/tutorials/${slug}/compose`, acknowledge ? { rev, text, acknowledge } : { rev, text })
        setLint(res.lint)
        setBlocked(null)
        if (acknowledge) {
          toast.warning("Saved with unresolved problems. This tutorial cannot be published.")
        } else {
          toast.success("Compose file saved")
        }
        void reload()
        return res.rev
      } catch (err) {
        // Reported here because the binding swallows a rejected save, so a caller awaiting binding.save() cannot tell success from failure.
        if (err instanceof ApiError && err.status === 422 && isLintBlock(err.body)) {
          setLint(err.body.lint)
          setBlocked({ findings: err.body.blocking, canOverride: err.body.canOverride })
        } else if (err instanceof ApiError && err.status === 429) {
          toast.error("Too many saves — try again shortly")
        } else if (!(err instanceof ApiError && err.status === 409)) {
          // 409 opens the conflict dialog, which says more than a toast would.
          toast.error("Could not save the compose file")
        }
        throw err
      }
    },
    [slug, reload],
  )

  const readConflictDoc = useCallback(
    (current: Record<string, unknown>) => String(current.text ?? ""),
    [],
  )

  const binding = useRevisionBinding({
    initialDoc: doc.text,
    initialRev: doc.rev,
    save: persist,
    readConflictDoc,
  })

  // Unsaved text is held in memory only, so ask the browser to warn before the tab closes.
  useEffect(() => {
    if (!binding.dirty) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [binding.dirty])

  // force: the checks run on the server on save, so an untouched file (one imported from disk with an error) must still be sent.
  const save = () => void binding.save({ force: true })

  const saveAnyway = () => {
    if (!blocked) return
    acknowledgeRef.current = [...new Set(blocked.findings.map((f) => f.id))]
    void binding.save({ force: true })
  }

  const blocking = lint.filter((f) => f.severity === "error")
  // Warnings do not stop a save; they stop publication.
  const warnings = lint.filter((f) => f.severity === "warning")

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="shrink-0 space-y-3 px-6 py-3">
        {!doc.editable && (
          <Alert>
            <LockIcon className="size-4" />
            <AlertTitle>Editing compose files is turned off on this server</AlertTitle>
            <AlertDescription>
              A compose file decides what runs on the host, so changing it is equivalent to
              administering the machine. An operator enables it with ALLOW_COMPOSE_EDITING=true.
            </AlertDescription>
          </Alert>
        )}

        {doc.liveSessions > 0 && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <UsersIcon className="size-3" />
            {doc.liveSessions} learner{doc.liveSessions === 1 ? " is" : "s are"} running this
            tutorial. They keep the current version until they reset.
          </p>
        )}

        {doc.editable && (
          <div className="flex items-center gap-3">
            {/* Explicit, not autosaved: every save rewrites the file that decides what runs on the host. */}
            <Button onClick={save} disabled={binding.status === "saving"}>
              {binding.status === "saving" ? "Saving…" : "Save compose file"}
            </Button>
            {binding.status === "editing" && (
              <span className="text-xs text-muted-foreground">Checks run when you save</span>
            )}
            {binding.status !== "editing" && blocking.length > 0 && (
              <span className="text-xs text-destructive">
                {blocking.length} problem{blocking.length === 1 ? "" : "s"} must be fixed first
              </span>
            )}
            {binding.status !== "editing" && blocking.length === 0 && warnings.length > 0 && (
              <span className="text-xs text-muted-foreground">
                {warnings.length} warning{warnings.length === 1 ? "" : "s"} — this saves and
                runs, but cannot be published
              </span>
            )}
          </div>
        )}
      </div>

      <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
        <ResizablePanel id="compose" defaultSize={62} minSize={30}>
          <CodeMirrorEditor
            value={binding.doc}
            onChange={binding.onChange}
            onSave={save}
            language="yaml"
            extraExtensions={schemaExt}
            readOnly={!doc.editable}
            ariaLabel="Compose file"
          />
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="findings" defaultSize={38} minSize={20}>
          <LintPanel findings={lint} buildContext={doc.buildContext} />
        </ResizablePanel>
      </ResizablePanelGroup>

      <LintBlockDialog
        blocking={blocked?.findings ?? null}
        canOverride={blocked?.canOverride ?? false}
        saving={binding.status === "saving"}
        onOverride={saveAnyway}
        onDismiss={() => setBlocked(null)}
      />

      <ConflictDialog
        conflict={binding.conflict}
        theirText={String(binding.conflict?.current.text ?? "")}
        mineText={binding.doc}
        language="yaml"
        onKeepMine={binding.keepMine}
        onTakeTheirs={binding.takeTheirs}
        onDismiss={binding.dismissConflict}
      />
    </div>
  )
}
