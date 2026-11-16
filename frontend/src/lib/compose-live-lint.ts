import { parse } from "yaml"
import { lintCompose, type LintFinding } from "@shared/compose-lint"

const MAX_YAML_BYTES = 256 * 1024

/** The same parse as the server's parseYamlSafely, which cannot be shared because its module reads the filesystem. The parser's alias limit (100 expansions, its default) stops an accidental alias bomb from hanging the author's tab. */
function parseSafely(text: string): unknown | null {
  if (text.length > MAX_YAML_BYTES) return null
  try {
    // `merge` because compose files use `<<:` and docker compose resolves it.
    const parsed: unknown = parse(text, { merge: true })
    return typeof parsed === "object" && parsed !== null ? parsed : null
  } catch {
    return null
  }
}

const INVALID_YAML: LintFinding = {
  id: "invalid-yaml",
  severity: "error",
  path: "",
  message: "The compose file is not valid YAML.",
}

/** Empty text reports "no services", not invalid YAML, matching the server. */
export function lintComposeText(text: string, primaryService: string): LintFinding[] {
  const parsed = parseSafely(text)
  if (parsed === null && text.trim()) return [INVALID_YAML]
  return lintCompose(parsed ?? {}, { primaryService })
}
