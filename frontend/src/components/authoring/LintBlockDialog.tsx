import type { LintFinding } from "@shared/compose-lint"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { AlertCircleIcon } from "lucide-react"

/**
 * Shown when the server refuses a compose save because the lint found errors.
 *
 * An error is a rule that should not need breaking — privileged, a docker
 * socket, a host namespace, a fixed host port. Everyone sees the same list of
 * what has to change. Only an admin is offered the way past it, and the
 * server enforces that independently: a teacher who sends the same
 * acknowledgement gets the same refusal.
 */
export function LintBlockDialog({
  blocking,
  canOverride,
  saving = false,
  onOverride,
  onDismiss,
}: {
  blocking: LintFinding[] | null
  canOverride: boolean
  saving?: boolean
  onOverride: () => void
  onDismiss: () => void
}) {
  const count = blocking?.length ?? 0

  return (
    <Dialog open={blocking !== null} onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {count} problem{count === 1 ? "" : "s"} must be fixed before this saves
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            A compose file decides what runs on this host. Each of these gives a learner a way
            out of their container, or stops a second learner starting the tutorial at all.
          </p>
          <ul className="max-h-64 space-y-2 overflow-auto rounded-md border border-border p-3">
            {(blocking ?? []).map((f, i) => (
              <li key={`${f.id}-${f.path}-${i}`} className="flex gap-2">
                <AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
                <div className="min-w-0">
                  <p className="text-sm">{f.message}</p>
                  <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                    {f.path || "(document)"}
                  </p>
                </div>
              </li>
            ))}
          </ul>
          {canOverride && (
            <p className="text-sm text-destructive">
              You can save this anyway because you are an administrator. The file will be
              written and the override recorded in the log, but the tutorial cannot be
              published until these are fixed.
            </p>
          )}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="outline" onClick={onDismiss}>
            Back to the editor
          </Button>
          {canOverride && (
            <Button variant="destructive" onClick={onOverride} disabled={saving}>
              {saving ? "Saving…" : "Save anyway"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
