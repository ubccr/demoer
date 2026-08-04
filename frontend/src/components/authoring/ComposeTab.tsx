import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import type { Extension } from "@codemirror/state"
import type { LintFinding } from "@shared/compose-lint"
import { ApiError, apiFetch } from "@/lib/api"
import { lintComposeText } from "@/lib/compose-live-lint"
import { isLintBlock, type ComposeDoc } from "@/types"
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
import { AlertTriangleIcon, LockIcon, UsersIcon } from "lucide-react"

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

  // The schema is ~75 KB, so it is loaded only when this tab is opened rather
  // than shipped in the entry bundle.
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
        // Schema intelligence is a convenience; the demoer rules below are what
        // actually gate a save, so losing it must not break the editor.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // Set immediately before an override save, and consumed by the next request.
  // A ref rather than state: it has to be readable by the save that follows in
  // the same tick, and it must never cause a render of its own.
  const acknowledgeRef = useRef<string[] | null>(null)

  const persist = useCallback(
    async (text: string, rev: number): Promise<number> => {
      const acknowledge = acknowledgeRef.current
      acknowledgeRef.current = null
      try {
        const res = await apiFetch<{ rev: number; lint: typeof doc.lint; mirror: { ok: boolean; error?: string }; unpublished: boolean }>(
          `/authoring/tutorials/${slug}/compose`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(acknowledge ? { rev, text, acknowledge } : { rev, text }),
          },
        )
        setLint(res.lint)
        setBlocked(null)
        if (!res.mirror.ok) {
          toast.error(
            `Saved, but could not be written to disk (${res.mirror.error}). ${res.unpublished ? "The tutorial has been unpublished." : ""}`,
          )
        } else if (acknowledge) {
          toast.warning("Saved with unresolved problems. This tutorial cannot be published.")
        } else {
          toast.success("Compose file saved")
        }
        void reload()
        return res.rev
      } catch (err) {
        // Reporting the outcome belongs here, not at the call site: the binding
        // swallows a rejected save to keep its own state machine simple, so a
        // caller awaiting binding.save() cannot tell success from failure.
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
    [slug, reload, doc.lint],
  )

  const readConflictDoc = useCallback(
    (current: Record<string, unknown>) => String(current.text ?? ""),
    [],
  )

  const binding = useRevisionBinding({
    docKey: `${slug}:compose`,
    initialDoc: doc.text,
    initialRev: doc.rev,
    save: persist,
    readConflictDoc,
    autosaveMs: 0, // compose is saved explicitly; see the note on the button
  })

  const extensions = useMemo(() => schemaExt, [schemaExt])

  /**
   * Re-run the checks as the author types.
   *
   * The panel used to show whatever the last save returned, so an author fixing
   * a finding had to save to learn whether they had fixed it — and the save is
   * the thing the findings can block. Running the same rules locally closes
   * that loop. The server still lints on save and its answer wins; these two
   * agree because they are the same module.
   *
   * Debounced rather than per-keystroke: half-typed YAML parses as nonsense,
   * and a panel that flashes "not valid YAML" between keys is noise.
   */
  useEffect(() => {
    const text = binding.initialDoc
    const timer = setTimeout(() => setLint(lintComposeText(text, doc.primaryService)), 350)
    return () => clearTimeout(timer)
  }, [binding.initialDoc, doc.primaryService])

  // persist reports the outcome; this only has to not throw past React.
  //
  // force: the checks run on the server, on save, so a file nobody has typed in
  // has to be sent for them to run at all. Without it, pressing Save on a
  // tutorial imported from disk with an error in it did nothing — no request, no
  // dialog, no message — and the same silence looked like the override being
  // withheld from the account that happened to be signed in.
  const save = () => void binding.save({ force: true })

  const saveAnyway = () => {
    if (!blocked) return
    acknowledgeRef.current = [...new Set(blocked.findings.map((f) => f.id))]
    void binding.save({ force: true })
  }

  const adoptDisk = async () => {
    try {
      const res = await apiFetch<{ rev: number }>(
        `/authoring/tutorials/${slug}/compose/adopt-disk`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rev: binding.rev }),
        },
      )
      toast.success(`Loaded the version from disk (revision ${res.rev})`)
      await reload()
    } catch {
      toast.error("Could not load the version from disk")
    }
  }

  const blocking = lint.filter((f) => f.severity === "error")
  // Warnings stop nothing here — they stop publication, which is the one place
  // the author needs to be told about them before they get there.
  const warnings = lint.filter((f) => f.severity === "warning")

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="shrink-0 space-y-3 px-6 py-3">
        {!doc.editable && (
          <Alert>
            <LockIcon className="size-4" />
            <AlertTitle>
              {doc.composeEditingEnabled
                ? "Only teachers and administrators can edit compose files"
                : "Editing compose files is turned off on this server"}
            </AlertTitle>
            <AlertDescription>
              A compose file decides what runs on the host, so changing it is equivalent to
              administering the machine.{" "}
              {!doc.composeEditingEnabled && "An operator enables it with ALLOW_COMPOSE_EDITING=true."}
            </AlertDescription>
          </Alert>
        )}

        {doc.mirrorError && (
          <Alert variant="destructive">
            <AlertTriangleIcon className="size-4" />
            <AlertTitle>Not written to disk</AlertTitle>
            <AlertDescription>
              {doc.mirrorError}. Tutorials start from the file on disk, so this cannot be
              published until the write succeeds.
            </AlertDescription>
          </Alert>
        )}

        {(doc.disk.state === "drift" || doc.disk.state === "stale") && (
          <Alert>
            <AlertTriangleIcon className="size-4" />
            <AlertTitle>
              {doc.disk.state === "drift"
                ? "The file on disk was changed outside the app"
                : "The file on disk is older than this version"}
            </AlertTitle>
            <AlertDescription className="space-y-2">
              <p>
                Tutorials start from the file on disk. Save to overwrite it — the previous
                contents are kept as a .bak file — or load the version from disk into the
                editor.
              </p>
              {doc.editable && (
                <Button variant="outline" size="sm" onClick={adoptDisk}>
                  Load the version from disk
                </Button>
              )}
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
            {/* Explicit rather than autosaved: every save rewrites the file that
                decides what runs on the host. */}
            <Button onClick={save} disabled={binding.status === "saving"}>
              {binding.status === "saving" ? "Saving…" : "Save compose file"}
            </Button>
            {blocking.length > 0 && (
              <span className="text-xs text-destructive">
                {blocking.length} problem{blocking.length === 1 ? "" : "s"} must be fixed first
              </span>
            )}
            {blocking.length === 0 && warnings.length > 0 && (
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
            binding={binding}
            language="yaml"
            extraExtensions={extensions}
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
        // initialDoc tracks the live local text, so this is what a failed save
        // was carrying.
        mineText={binding.initialDoc}
        language="yaml"
        onKeepMine={binding.keepMine}
        onTakeTheirs={binding.takeTheirs}
        onDismiss={binding.dismissConflict}
      />
    </div>
  )
}
