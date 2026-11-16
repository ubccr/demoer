import { useMemo } from "react"
import CodeMirror from "@uiw/react-codemirror"
import type { Extension } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { unifiedMergeView } from "@codemirror/merge"
import { markdown } from "@codemirror/lang-markdown"
import { yaml } from "@codemirror/lang-yaml"
import { oneDark } from "@codemirror/theme-one-dark"
import { useTheme } from "@/components/theme-provider"
import { cn } from "@/lib/utils"

/** `original` is the baseline, so the diff reads as what turns it into `current`. Per-chunk accept and reject are off: neither caller can save a half-merged result. */
export function DiffView({
  original,
  current,
  language,
  className,
  ariaLabel = "Differences",
}: {
  original: string
  current: string
  language: "markdown" | "yaml"
  className?: string
  ariaLabel?: string
}) {
  const { resolvedTheme } = useTheme()

  // unifiedMergeView diffs when the extension is built, so a fresh array on every render would re-diff the whole document each time.
  const extensions = useMemo<Extension[]>(
    () => [
      language === "markdown" ? markdown() : yaml(),
      EditorView.lineWrapping,
      EditorView.editable.of(false),
      unifiedMergeView({
        original,
        mergeControls: false,
        gutter: true,
        highlightChanges: true,
      }),
    ],
    [language, original],
  )

  if (original === current) {
    return (
      <p className={cn("p-3 text-xs text-muted-foreground", className)}>
        These two versions are identical.
      </p>
    )
  }

  return (
    <CodeMirror
      value={current}
      theme={resolvedTheme === "dark" ? oneDark : "light"}
      extensions={extensions}
      editable={false}
      aria-label={ariaLabel}
      basicSetup={{
        lineNumbers: false,
        foldGutter: false,
        highlightActiveLine: false,
        highlightActiveLineGutter: false,
      }}
      className={cn("text-xs [&_.cm-scroller]:font-mono", className)}
    />
  )
}
