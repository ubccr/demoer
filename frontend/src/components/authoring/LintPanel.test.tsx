import { describe, it, expect, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import type { LintFinding } from "@shared/compose-lint"
import { LintPanel } from "./LintPanel"

vi.mock("@/components/theme-provider", () => ({
  useTheme: () => ({ theme: "light", resolvedTheme: "light", setTheme: () => {} }),
}))

const FINDINGS: LintFinding[] = [
  { id: "missing-tty", severity: "info", path: "services.a", message: "No tty." },
  { id: "missing-pids-limit", severity: "warning", path: "services.a", message: "No process limit." },
  { id: "privileged", severity: "error", path: "services.a.privileged", message: "A privileged container.", doc: "3" },
]

function panel(findings = FINDINGS) {
  return render(<LintPanel findings={findings} buildContext={[]} />)
}

describe("LintPanel", () => {
  it("orders the findings by severity", () => {
    panel()
    const messages = screen.getAllByText(/^(A privileged container|No process limit|No tty)\.$/)
    expect(messages.map((m) => m.textContent)).toEqual([
      "A privileged container.",
      "No process limit.",
      "No tty.",
    ])
  })

  // Colour alone would leave the level invisible to a screen reader, and
  // indistinguishable for a reader who cannot separate red from amber.
  it("names the severity of every finding for assistive technology", () => {
    panel()
    expect(screen.getByText("Error:")).toBeInTheDocument()
    expect(screen.getByText("Warning:")).toBeInTheDocument()
    expect(screen.getByText("Information:")).toBeInTheDocument()
  })

  it("gives each severity its own icon and accent", () => {
    const { container } = panel()
    const rows = container.querySelectorAll("li")
    expect(rows[0]?.className).toContain("border-l-destructive")
    expect(rows[1]?.className).toContain("border-l-warning")
    // Three distinct icon shapes, not three colours of one shape.
    const icons = [...container.querySelectorAll("li svg")].map((s) => s.getAttribute("class"))
    expect(icons[0]).toContain("text-destructive")
    expect(icons[1]).toContain("text-warning")
    expect(icons[2]).toContain("text-muted-foreground")
    expect(new Set([...container.querySelectorAll("li svg")].map((s) => s.innerHTML)).size).toBe(3)
  })

  // Warnings block publishing, so a file with only warnings must not read as
  // "nothing is wrong" in the header.
  it("counts warnings in the header as well as errors", () => {
    panel()
    expect(screen.getByText("1 error")).toBeInTheDocument()
    expect(screen.getByText("1 warning")).toBeInTheDocument()
  })

  it("shows no counts when the file is clean", () => {
    panel([])
    expect(screen.getByText("Nothing to report.")).toBeInTheDocument()
    expect(screen.queryByText(/error/)).not.toBeInTheDocument()
    expect(screen.queryByText(/warning/)).not.toBeInTheDocument()
  })

  // The route header has a Help button that opens the same dialog, so a second
  // entry point here was redundant. The per-finding citations remain.
  it("has no guide button of its own, but keeps the per-finding citation", () => {
    panel()
    expect(screen.queryByRole("button", { name: "Guide" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "guide §3" })).toBeInTheDocument()
  })
})
