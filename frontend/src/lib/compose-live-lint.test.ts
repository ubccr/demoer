import { describe, it, expect } from "vitest"
import { lintComposeText } from "./compose-live-lint"

/**
 * The browser copy of the checks. The rules are the backend's module, so these
 * cases cover the parsing wrapper rather than the rules: what the author sees
 * while typing must match what the save will say, including for the awkward
 * inputs an editor produces mid-edit.
 */
const OK = `
services:
  shell:
    image: alpine:3.21
    tty: true
    stdin_open: true
    mem_limit: 256m
    cpus: "0.5"
    pids_limit: 128
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
`

describe("lintComposeText", () => {
  it("reports nothing for a hardened file", () => {
    expect(lintComposeText(OK, "shell").filter((f) => f.severity !== "info")).toEqual([])
  })

  it("finds the same errors the server would", () => {
    const ids = lintComposeText(
      "services:\n  a:\n    image: alpine:3.21\n    privileged: true\n    ports: ['8080:80']\n",
      "a",
    )
      .filter((f) => f.severity === "error")
      .map((f) => f.id)
    expect(ids).toContain("privileged")
    expect(ids).toContain("fixed-host-port")
    expect(ids).toContain("port-not-loopback")
  })

  it("reports invalid YAML as an error", () => {
    const out = lintComposeText("services:\n  a:\n   - [unbalanced\n", "a")
    expect(out).toEqual([
      { id: "invalid-yaml", severity: "error", path: "", message: "The compose file is not valid YAML." },
    ])
  })

  // Clearing the editor to start again is a normal thing to do, and must not
  // be reported as broken syntax.
  it("treats empty text as an empty document, not as broken YAML", () => {
    for (const empty of ["", "   ", "\n\n"]) {
      const ids = lintComposeText(empty, "").map((f) => f.id)
      expect(ids).toContain("no-services")
      expect(ids).not.toContain("invalid-yaml")
    }
  })

  it("uses the primary service the settings name", () => {
    const yaml =
      "services:\n  web:\n    image: nginx:1.27-alpine\n    labels:\n      demoer.exec: \"false\"\n  shell:\n    image: alpine:3.21\n"
    expect(lintComposeText(yaml, "web").map((f) => f.id)).toContain("primary-not-attachable")
    expect(lintComposeText(yaml, "shell").map((f) => f.id)).not.toContain("primary-not-attachable")
  })

  // Not a security control — the server lints again — but an alias bomb would
  // otherwise expand inside the tab the author is typing in.
  it("refuses to expand an alias bomb", () => {
    const bomb =
      "services:\n" + Array.from({ length: 200 }, (_, i) => `  a${i}: &a${i} {x: *a${i > 0 ? i - 1 : 0}}`).join("\n")
    const out = lintComposeText(bomb, "")
    expect(out).toEqual([
      { id: "invalid-yaml", severity: "error", path: "", message: "The compose file is not valid YAML." },
    ])
  })
})
