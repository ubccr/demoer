import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { HistoryTab } from "./HistoryTab"
import type { AuthoringDetail } from "@/types"
import * as api from "@/lib/api"

vi.mock("@/components/theme-provider", () => ({
  useTheme: () => ({ theme: "light", resolvedTheme: "light", setTheme: () => {} }),
}))

const DETAIL = {
  slug: "demo",
  pages: [
    { id: "page-1", position: 1, title: "Intro", bytes: 20, rev: 4, updatedAt: null },
    { id: "page-2", position: 2, title: "", bytes: 10, rev: 1, updatedAt: null },
  ],
} as unknown as AuthoringDetail

const HOUR = 3_600_000

const PAGE_HISTORY = {
  kept: 5,
  revisions: [
    { id: "r3", rev: 4, bytes: 30, savedBy: { id: "u2", name: "Grace" }, createdAt: Date.now() - HOUR },
    { id: "r2", rev: 3, bytes: 20, savedBy: { id: "u1", name: "Ada" }, createdAt: Date.now() - 2 * HOUR },
    { id: "r1", rev: 2, bytes: 10, savedBy: null, createdAt: Date.now() - 3 * HOUR },
  ],
}

const CONTENT: Record<string, string> = {
  r3: "line one\nline three\n",
  r2: "line one\nline two\n",
  r1: "line one\n",
}

function mockApi() {
  return vi.spyOn(api, "apiFetch").mockImplementation(async (path: string) => {
    const rev = /\/history\/(\w+)$/.exec(path)?.[1]
    if (rev) return { content: CONTENT[rev] ?? "" } as never
    if (path.includes("doc=compose")) return { kept: 5, revisions: [] } as never
    return PAGE_HISTORY as never
  })
}

describe("HistoryTab", () => {
  beforeEach(() => vi.restoreAllMocks())

  it("lists versions newest first, with who saved and when", async () => {
    mockApi()
    render(<HistoryTab slug="demo" detail={DETAIL} />)
    expect(await screen.findByText("Version 4")).toBeInTheDocument()
    expect(screen.getByText(/Grace/)).toBeInTheDocument()
    expect(screen.getByText(/1 hour ago/)).toBeInTheDocument()
    // The newest is the text the editor currently holds.
    expect(screen.getByText("current")).toBeInTheDocument()
    // A revision whose author is gone still lists.
    expect(screen.getByText(/Unknown/)).toBeInTheDocument()
  })

  it("says how many versions are kept", async () => {
    mockApi()
    render(<HistoryTab slug="demo" detail={DETAIL} />)
    expect(await screen.findByText(/The last 5 versions are kept/)).toBeInTheDocument()
  })

  /**
   * A version is diffed against the one saved before it, not against the
   * current text — otherwise the newest entry, which *is* the current text,
   * would always render an empty diff.
   */
  it("diffs a version against its predecessor", async () => {
    const user = userEvent.setup()
    mockApi()
    render(<HistoryTab slug="demo" detail={DETAIL} />)
    await user.click(await screen.findByText("Version 4"))
    await waitFor(() => expect(screen.getByText(/What version 4 changed/)).toBeInTheDocument())
    // r3 against r2: "line two" removed, "line three" added.
    await waitFor(() => expect(document.querySelector(".cm-deletedChunk")).not.toBeNull())
    expect(document.querySelector(".cm-deletedChunk")?.textContent).toContain("line two")
    expect(document.querySelector(".cm-content")?.textContent).toContain("line three")
  })

  it("switches documents and refetches", async () => {
    const user = userEvent.setup()
    const spy = mockApi()
    render(<HistoryTab slug="demo" detail={DETAIL} />)
    await screen.findByText("Version 4")
    await user.click(screen.getByRole("button", { name: /Compose file/ }))
    expect(await screen.findByText(/No saved versions yet/)).toBeInTheDocument()
    expect(spy.mock.calls.some(([p]) => String(p).includes("doc=compose"))).toBe(true)
  })

  it("labels an untitled page by its position", async () => {
    mockApi()
    render(<HistoryTab slug="demo" detail={DETAIL} />)
    expect(await screen.findByRole("button", { name: /Page 2/ })).toBeInTheDocument()
  })
})
