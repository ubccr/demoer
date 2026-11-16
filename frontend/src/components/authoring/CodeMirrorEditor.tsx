import { useMemo, useRef } from "react"
import CodeMirror from "@uiw/react-codemirror"
import type { Extension } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import { linter, lintGutter, type LintSource } from "@codemirror/lint"
import { markdown } from "@codemirror/lang-markdown"
import { yaml } from "@codemirror/lang-yaml"
import { oneDark } from "@codemirror/theme-one-dark"
import { useTheme } from "@/components/theme-provider"

export interface CodeMirrorEditorProps {
  value: string
  onChange: (next: string) => void
  /** Runs on Ctrl/Cmd-S. */
  onSave: () => void
  language: "markdown" | "yaml"
  lintSources?: LintSource[]
  extraExtensions?: Extension[]
  readOnly?: boolean
  height?: string
  ariaLabel: string
}

export function CodeMirrorEditor({
  value,
  onChange,
  onSave,
  language,
  lintSources,
  extraExtensions,
  readOnly = false,
  height = "100%",
  ariaLabel,
}: CodeMirrorEditorProps) {
  const { resolvedTheme } = useTheme()
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave

  // Must be memoised, and so must `lintSources` and `extraExtensions`: @uiw/react-codemirror reconfigures the editor whenever this array's identity changes.
  const extensions = useMemo<Extension[]>(() => {
    const base: Extension[] = [
      language === "markdown" ? markdown() : yaml(),
      EditorView.lineWrapping,
      keymap.of([
        {
          key: "Mod-s",
          preventDefault: true,
          run: () => {
            onSaveRef.current()
            return true
          },
        },
      ]),
    ]
    for (const source of lintSources ?? []) base.push(linter(source))
    if (lintSources?.length) base.push(lintGutter())
    if (extraExtensions) base.push(...extraExtensions)
    return base
  }, [language, lintSources, extraExtensions])

  return (
    <CodeMirror
      value={value}
      height={height}
      theme={resolvedTheme === "dark" ? oneDark : "light"}
      extensions={extensions}
      editable={!readOnly}
      onChange={onChange}
      aria-label={ariaLabel}
      basicSetup={{
        lineNumbers: language === "yaml",
        foldGutter: language === "yaml",
        highlightActiveLine: false,
        highlightActiveLineGutter: false,
        // Tab indents YAML, where structure is significant. In markdown it must stay a focus move, or keyboard users get trapped in the editor.
        indentOnInput: language === "yaml",
      }}
      indentWithTab={language === "yaml"}
      className="h-full text-sm [&_.cm-editor]:h-full [&_.cm-scroller]:font-mono"
    />
  )
}
