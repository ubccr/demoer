import { parse } from "yaml"
import { lintCompose, type LintFinding } from "@shared/compose-lint"

/** Only the parsing is duplicated here: the server's parseYamlSafely lives in a module that reads the filesystem. The limits are not a security control on this side; they stop an accidental alias bomb from hanging the author's tab. */
const MAX_YAML_BYTES = 256 * 1024
const MAX_YAML_ALIASES = 100
const MAX_YAML_NODES = 50_000

function aliasCount(text: string): number {
  return (text.match(/(?:^|[\s[{,])[&*][A-Za-z0-9_.\-]+/g) ?? []).length
}

function withinNodeBudget(value: unknown, budget = MAX_YAML_NODES): boolean {
  let seen = 0
  const walk = (v: unknown): boolean => {
    if (++seen > budget) return false
    if (Array.isArray(v)) return v.every(walk)
    if (v && typeof v === "object") return Object.values(v).every(walk)
    return true
  }
  return walk(value)
}

function parseSafely(text: string): unknown | null {
  if (text.length > MAX_YAML_BYTES) return null
  if (aliasCount(text) > MAX_YAML_ALIASES) return null
  try {
    const parsed: unknown = parse(text)
    if (typeof parsed !== "object" || parsed === null) return null
    return withinNodeBudget(parsed) ? parsed : null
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
