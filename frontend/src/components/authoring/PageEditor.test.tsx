import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, waitFor, fireEvent } from "@testing-library/react"
import { PageEditor } from "./PageEditor"
import { usePageDrafts } from "./usePageDrafts"
import * as api from "@/lib/api"

vi.mock("@/components/theme-provider", () => ({
  useTheme: () => ({ theme: "light", resolvedTheme: "light", setTheme: () => {} }),
}))

const PAGE = {
  id: "page-1",
  position: 1,
  title: "Intro",
  content: "# Loaded from the server\n\nBody text.",
  rev: 3,
  updatedAt: null,
}

function mockFetch(page = PAGE) {
  return vi.spyOn(api, "apiFetch").mockImplementation(async (path: string) => {
    if (path.includes("/pages/")) return page as never
    return {} as never
  })
}

/** The editor is a view onto the drafts store, so the two are exercised together. */
function Harness({ pageId, onDirty }: { pageId: string; onDirty?: (n: number) => void }) {
  const drafts = usePageDrafts("demo")
  onDirty?.(drafts.dirtyIds.length)
  return (
    <PageEditor
      slug="demo"
      pageId={pageId}
      draft={drafts.drafts[pageId]}
      onSeed={drafts.seed}
      onEdit={drafts.edit}
      assetNames={[]}
      pageCount={2}
      position={1}
    />
  )
}

describe("PageEditor", () => {
  beforeEach(() => vi.restoreAllMocks())

  /**
   * Regression test, carried over from when the editor owned its own text: it
   * mounted while the fetch was still in flight and seeded with "", then never
   * re-seeded. Every page opened blank while the API returned it correctly.
   */
  it("shows the fetched content once loading finishes", async () => {
    mockFetch()
    render(<Harness pageId="page-1" />)
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Page title" })).toBeInTheDocument(),
    )
    await waitFor(() =>
      expect(screen.getAllByText(/Loaded from the server/).length).toBeGreaterThan(0),
    )
  })

  it("shows a loading state before the page arrives", () => {
    vi.spyOn(api, "apiFetch").mockImplementation(() => new Promise(() => {}))
    const { container } = render(<Harness pageId="page-1" />)
    expect(screen.queryByRole("textbox", { name: "Page title" })).not.toBeInTheDocument()
    expect(container.querySelector("svg")).toBeInTheDocument()
  })

  it("seeds the title input from the loaded page", async () => {
    mockFetch()
    render(<Harness pageId="page-1" />)
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Page title" })).toHaveValue("Intro"),
    )
  })

  it("says so when the page cannot be loaded", async () => {
    vi.spyOn(api, "apiFetch").mockRejectedValue(new Error("nope"))
    render(<Harness pageId="page-1" />)
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument()
  })

  // Typing no longer saves anything, so the only evidence a keystroke reached
  // the store is the dirty count.
  //
  // fireEvent rather than userEvent.type: jsdom gives every element a zero-sized
  // box at the origin, so a coordinate-based click lands on whichever element is
  // last painted there — here the resize handle between the editor and the
  // preview — and the input never receives focus. A change event is what a
  // controlled input actually reacts to.
  it("marks the page unsaved when the title is edited, without saving", async () => {
    const spy = mockFetch()
    let dirty = 0
    render(<Harness pageId="page-1" onDirty={(n) => (dirty = n)} />)
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Page title" })).toHaveValue("Intro"))

    fireEvent.change(screen.getByRole("textbox", { name: "Page title" }), {
      target: { value: "Intro edited" },
    })
    await waitFor(() => expect(dirty).toBe(1))
    // One GET for the page, and nothing else. Autosave used to POST here.
    expect(
      spy.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST"),
    ).toHaveLength(0)
  })

  it("switches to the other page's content", async () => {
    const second = { ...PAGE, id: "page-2", title: "Second", content: "# Second page" }
    vi.spyOn(api, "apiFetch").mockImplementation(async (path: string) =>
      (path.endsWith("page-2") ? second : PAGE) as never,
    )
    const { rerender } = render(<Harness pageId="page-1" />)
    await waitFor(() =>
      expect(screen.getAllByText(/Loaded from the server/).length).toBeGreaterThan(0),
    )
    rerender(<Harness pageId="page-2" />)
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Page title" })).toHaveValue("Second"),
    )
  })
})
