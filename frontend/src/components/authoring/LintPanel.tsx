import { useState } from "react"
import type { LintFinding } from "@shared/compose-lint"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { DocsDialog } from "./DocsDialog"
import {
  OctagonAlertIcon,
  TriangleAlertIcon,
  InfoIcon,
  CheckCircleIcon,
  FolderIcon,
  FileIcon,
} from "lucide-react"

const ORDER = { error: 0, warning: 1, info: 2 } as const

/**
 * One look per level, and the level is what decides what the author can do:
 * an error stops the save, a warning stops publication, info stops nothing.
 *
 * Shape carries the distinction as well as colour — octagon, triangle, circle —
 * so the three stay apart for a reader who cannot separate red from amber. The
 * accent stripe repeats it a third time, which is what makes a long list
 * scannable without reading every message.
 */
const SEVERITY = {
  error: {
    label: "Error",
    Icon: OctagonAlertIcon,
    icon: "text-destructive",
    stripe: "border-l-destructive bg-destructive/5",
  },
  warning: {
    label: "Warning",
    Icon: TriangleAlertIcon,
    icon: "text-warning",
    stripe: "border-l-warning bg-warning/5",
  },
  info: {
    label: "Information",
    Icon: InfoIcon,
    icon: "text-muted-foreground",
    stripe: "border-l-border",
  },
} as const

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1048576).toFixed(1)} MB`
}

export function LintPanel({
  findings,
  buildContext,
}: {
  findings: LintFinding[]
  buildContext: { name: string; size: number; dir: boolean }[]
}) {
  const sorted = [...findings].sort((a, b) => ORDER[a.severity] - ORDER[b.severity])
  const errors = sorted.filter((f) => f.severity === "error").length
  // Warnings get their own count because they now stop publication. Showing
  // only the error count read as "nothing is wrong" on a file that cannot ship.
  const warnings = sorted.filter((f) => f.severity === "warning").length

  // Only a finding opens the guide from here, and a finding always cites a
  // section. The header's Help button covers opening it at the top, so this
  // panel no longer carries a button of its own. `open` is tracked separately
  // from the section so citing the same section twice still reopens it.
  const [guideOpen, setGuideOpen] = useState(false)
  const [guideSection, setGuideSection] = useState<string | null>(null)

  function openGuide(section: string) {
    setGuideSection(section)
    setGuideOpen(true)
  }

  return (
    <div className="h-full overflow-y-auto border-l border-border">
      <div className="flex items-center gap-2 border-b border-border px-4 py-2">
        <h3 className="text-sm font-medium">Checks</h3>
        {errors > 0 && (
          <Badge variant="destructive">
            {errors} error{errors === 1 ? "" : "s"}
          </Badge>
        )}
        {warnings > 0 && (
          <Badge className="border-transparent bg-warning text-warning-foreground">
            {warnings} warning{warnings === 1 ? "" : "s"}
          </Badge>
        )}
      </div>

      {sorted.length === 0 ? (
        <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <CheckCircleIcon className="size-4 text-emerald-500" />
          Nothing to report.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {sorted.map((f, i) => {
            const s = SEVERITY[f.severity]
            return (
            <li
              key={`${f.id}-${f.path}-${i}`}
              className={cn("flex gap-2 border-l-2 px-4 py-3", s.stripe)}
            >
              <s.Icon className={cn("mt-0.5 size-4 shrink-0", s.icon)} aria-hidden />
              <div className="min-w-0">
                {/* The icon is the only thing carrying the level visually, and
                    it says nothing to a screen reader. */}
                <span className="sr-only">{s.label}: </span>
                <p className="text-sm">{f.message}</p>
                <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                  {f.path || "(document)"}
                  {f.doc && (
                    <>
                      {" · "}
                      {/* The guide is the reasoning behind every rule here, so
                          it opens in place rather than sending the author to
                          GitHub and out of the editor. */}
                      <button
                        type="button"
                        onClick={() => openGuide(f.doc!)}
                        className="cursor-pointer underline hover:text-foreground"
                      >
                        guide §{f.doc}
                      </button>
                    </>
                  )}
                </p>
              </div>
            </li>
            )
          })}
        </ul>
      )}

      {buildContext.length > 0 && (
        <div className="border-t border-border">
          <div className="px-4 py-2">
            <h3 className="text-sm font-medium">Build context</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Files beside the compose file. Edit these on the server — the app does not
              manage them, but the compose file can refer to them.
            </p>
          </div>
          <ul className="px-4 pb-4">
            {buildContext.map((f) => (
              <li key={f.name} className="flex items-center gap-2 py-1 text-xs">
                {f.dir ? (
                  <FolderIcon className="size-3.5 text-muted-foreground" />
                ) : (
                  <FileIcon className="size-3.5 text-muted-foreground" />
                )}
                <span className="font-mono">{f.name}</span>
                {!f.dir && <span className="text-muted-foreground">{formatBytes(f.size)}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <DocsDialog
        open={guideOpen}
        doc="secure-tutorials"
        section={guideSection}
        onOpenChange={setGuideOpen}
      />
    </div>
  )
}
