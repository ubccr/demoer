import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { DiffView } from "./DiffView"
import type { ConflictResponse } from "@/types"

/**
 * Shown when a save is rejected because someone else changed the document
 * first. The server sends its current version inside the 409, so both options
 * can be offered without another request.
 *
 * The two versions are shown as a diff rather than as their full text: the
 * choice on offer is "overwrite their work", and nobody can make that call by
 * reading two documents side by side and spotting the difference by eye.
 *
 * Their version is the baseline and the reader's own text is the document, so
 * the diff reads as what "Keep mine and overwrite" would do to what is stored.
 */
export function ConflictDialog({
  conflict,
  theirText,
  mineText,
  language,
  onKeepMine,
  onTakeTheirs,
  onDismiss,
}: {
  conflict: ConflictResponse | null
  theirText: string
  /** The caller's unsaved text — the left-hand side of the decision. */
  mineText: string
  language: "markdown" | "yaml"
  onKeepMine: () => void
  onTakeTheirs: () => void
  onDismiss: () => void
}) {
  const who =
    (conflict?.current.updatedBy as { name?: string } | undefined)?.name ?? "Someone else"
  const identical = mineText === theirText

  return (
    <Dialog open={conflict !== null} onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{who} edited this first</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Your changes have not been saved. Keep yours and overwrite theirs, or load their
            version and lose yours.
          </p>
          <div className="rounded-md border border-border">
            <div className="border-b border-border px-3 py-1.5 text-xs font-medium text-muted-foreground">
              {identical
                ? "Your text and their version are identical"
                : "Your version, compared against theirs"}
            </div>
            {identical ? (
              <p className="p-3 text-xs text-muted-foreground">
                Only the revision number moved. Either button is safe.
              </p>
            ) : (
              <DiffView
                original={theirText}
                current={mineText}
                language={language}
                className="max-h-[50vh] overflow-auto"
                ariaLabel="Differences between your text and their version"
              />
            )}
          </div>
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="outline" onClick={onTakeTheirs}>
            Use their version
          </Button>
          <Button onClick={onKeepMine}>Keep mine and overwrite</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
