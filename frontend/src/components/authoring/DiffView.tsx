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

/**
 * A read-only unified diff of two texts.
 *
 * `original` is the baseline and `current` is the document, so the diff reads
 * as "what turns the baseline into this" — which is the direction both callers
 * want. The conflict dialog asks "what would my save do to what is stored";
 * the history tab asks "what did this version change".
 *
 * Per-chunk accept and reject controls are off. Neither caller has anywhere to
 * put a half-merged result, so offering one would invent a third outcome that
 * nothing saves.
 */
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

  // unifiedMergeView diffs when the extension is built, so a fresh array on
  // every render would re-diff the whole document each time.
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
