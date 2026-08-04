import { useMemo } from "react"
import CodeMirror from "@uiw/react-codemirror"
import type { Extension } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import { linter, lintGutter, type LintSource } from "@codemirror/lint"
import { markdown } from "@codemirror/lang-markdown"
import { yaml } from "@codemirror/lang-yaml"
import { oneDark } from "@codemirror/theme-one-dark"
import { useTheme } from "@/components/theme-provider"
import type { EditorBinding } from "./editor-binding"

export interface CodeMirrorEditorProps {
  /**
   * Who owns the text. Never a value/onChange pair — see editor-binding.ts for
   * why that indirection is load-bearing.
   */
  binding: EditorBinding
  language: "markdown" | "yaml"
  lintSources?: LintSource[]
  extraExtensions?: Extension[]
  readOnly?: boolean
  height?: string
  ariaLabel: string
}

export function CodeMirrorEditor({
  binding,
  language,
  lintSources,
  extraExtensions,
  readOnly = false,
  height = "100%",
  ariaLabel,
}: CodeMirrorEditorProps) {
  const { resolvedTheme } = useTheme()

  // Must be memoised. @uiw/react-codemirror reconfigures whenever this array's
  // identity changes, and an inline array would rebuild the editor on every
  // render — destroying the selection and the undo history as it went.
  const extensions = useMemo<Extension[]>(() => {
    const base: Extension[] = [
      language === "markdown" ? markdown() : yaml(),
      EditorView.lineWrapping,
      keymap.of([
        {
          key: "Mod-s",
          preventDefault: true,
          run: () => {
            // Same intent as the Save button, so the same force: asking to save
            // a file you have not typed in has to reach the server.
            void binding.save({ force: true })
            return true
          },
        },
      ]),
    ]
    for (const source of lintSources ?? []) base.push(linter(source))
    if (lintSources?.length) base.push(lintGutter())
    if (extraExtensions) base.push(...extraExtensions)
    // A CRDT binding contributes its own collaborative extensions here.
    base.push(...binding.extensions)
    return base
    // `binding.save` is stable per document; depending on the whole binding
    // object would rebuild the editor on every status change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, lintSources, extraExtensions, binding.extensions])

  return (
    <CodeMirror
      value={binding.initialDoc}
      height={height}
      theme={resolvedTheme === "dark" ? oneDark : "light"}
      extensions={extensions}
      editable={!readOnly}
      onChange={binding.onLocalChange}
      aria-label={ariaLabel}
      basicSetup={{
        lineNumbers: language === "yaml",
        foldGutter: language === "yaml",
        highlightActiveLine: false,
        highlightActiveLineGutter: false,
        // Tab indents YAML, where structure is significant. In markdown it must
        // stay a focus move, or keyboard users get trapped in the editor.
        indentOnInput: language === "yaml",
      }}
      indentWithTab={language === "yaml"}
      className="h-full text-sm [&_.cm-editor]:h-full [&_.cm-scroller]:font-mono"
    />
  )
}
