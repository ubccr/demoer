import { describe, it, expect, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { ConflictDialog } from "./ConflictDialog"
import type { ConflictResponse } from "@/types"

vi.mock("@/components/theme-provider", () => ({
  useTheme: () => ({ theme: "light", resolvedTheme: "light", setTheme: () => {} }),
}))

const CONFLICT = {
  error: "conflict",
  code: "stale_revision",
  currentRev: 7,
  current: { updatedBy: { name: "Ada" } },
} as unknown as ConflictResponse

// The dialog renders through a portal, so the tree under test is document.body
// rather than the container render() returns. Querying the container instead
// silently matches nothing, which makes a "no such element" assertion pass for
// the wrong reason.
const inDialog = (selector: string) => document.body.querySelectorAll(selector)

function open(props: Partial<React.ComponentProps<typeof ConflictDialog>> = {}) {
  return render(
    <ConflictDialog
      conflict={CONFLICT}
      theirText={"line one\nline two\n"}
      mineText={"line one\nline two changed\n"}
      language="markdown"
      onKeepMine={() => {}}
      onTakeTheirs={() => {}}
      onDismiss={() => {}}
      {...props}
    />,
  )
}

describe("ConflictDialog", () => {
  it("names who saved first", () => {
    open()
    expect(screen.getByText("Ada edited this first")).toBeInTheDocument()
  })

  // The point of the diff: the reader is being asked to overwrite someone
  // else's work, so what would be lost has to be on screen.
  it("shows their removed text and the reader's replacement", () => {
    open()
    const deleted = inDialog(".cm-deletedChunk")[0]
    expect(deleted).toBeDefined()
    expect(deleted?.textContent).toContain("line two")
    // The editor holds the reader's own version.
    expect(inDialog(".cm-content")[0]?.textContent).toContain("line two changed")
  })

  it("marks the changed line rather than the whole document", () => {
    open()
    expect(inDialog(".cm-changedLine").length).toBe(1)
    // Unchanged first line is not flagged.
    expect(inDialog(".cm-content")[0]?.textContent).toContain("line one")
  })

  it("offers no per-chunk accept or reject controls", () => {
    open()
    // Guard against the assertion passing because the editor never rendered.
    // cm-merge-b is what unifiedMergeView puts on the editor it drives.
    expect(inDialog(".cm-merge-b").length).toBe(1)
    expect(inDialog(".cm-chunkButtons").length).toBe(0)
  })

  // A save can lose the race without the text differing — someone saved the
  // same edit first. A diff view would render an empty, confusing panel.
  it("says so when the two versions are identical", () => {
    open({ mineText: "same\n", theirText: "same\n" })
    expect(screen.getByText(/identical/i)).toBeInTheDocument()
    expect(screen.getByText(/Only the revision number moved/)).toBeInTheDocument()
    expect(inDialog(".cm-content").length).toBe(0)
  })

  it("wires both decisions", async () => {
    const user = userEvent.setup()
    const onKeepMine = vi.fn()
    const onTakeTheirs = vi.fn()
    open({ onKeepMine, onTakeTheirs })
    await user.click(screen.getByRole("button", { name: "Keep mine and overwrite" }))
    expect(onKeepMine).toHaveBeenCalledOnce()
    await user.click(screen.getByRole("button", { name: "Use their version" }))
    expect(onTakeTheirs).toHaveBeenCalledOnce()
  })

  it("stays closed without a conflict", () => {
    open({ conflict: null })
    expect(screen.queryByText(/edited this first/)).not.toBeInTheDocument()
  })
})
