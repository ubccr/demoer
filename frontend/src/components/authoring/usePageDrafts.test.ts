import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { usePageDrafts } from "./usePageDrafts"
import { ApiError } from "@/lib/api"
import * as api from "@/lib/api"

function seeded() {
  const view = renderHook(() => usePageDrafts("demo"))
  act(() => {
    view.result.current.seed("p1", { content: "one", title: "One", rev: 1 })
    view.result.current.seed("p2", { content: "two", title: "Two", rev: 4 })
  })
  return view
}

function conflictError(current: Record<string, unknown>, currentRev: number) {
  return new ApiError(
    "/x",
    { status: 409, statusText: "Conflict" } as Response,
    "conflict",
    { error: "conflict", code: "stale_revision", doc: "page", yourRev: 1, currentRev, current },
  )
}

describe("usePageDrafts", () => {
  beforeEach(() => vi.restoreAllMocks())

  it("keeps a draft per page and counts only the changed ones", () => {
    const view = seeded()
    expect(view.result.current.dirtyIds).toEqual([])
    act(() => view.result.current.edit("p1", { content: "one edited" }))
    expect(view.result.current.dirtyIds).toEqual(["p1"])
    expect(view.result.current.drafts.p2?.dirty).toBe(false)
  })

  // The seed runs whenever a page is opened; it must not discard what the author typed the last time they were on it.
  it("does not overwrite an edited draft when the page is opened again", () => {
    const view = seeded()
    act(() => view.result.current.edit("p1", { content: "mine" }))
    act(() => view.result.current.seed("p1", { content: "server", title: "One", rev: 1 }))
    expect(view.result.current.drafts.p1?.content).toBe("mine")
  })

  it("saves every changed page in one run and clears the flags", async () => {
    const spy = vi.spyOn(api, "apiPost").mockResolvedValue({ rev: 9 } as never)
    const view = seeded()
    act(() => {
      view.result.current.edit("p1", { content: "one edited" })
      view.result.current.edit("p2", { title: "Two edited" })
    })
    await act(async () => {
      const r = await view.result.current.save()
      expect(r.saved).toBe(2)
    })
    expect(spy).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(view.result.current.dirtyIds).toEqual([]))
    // The revision the server returned is what the next save is based on.
    expect(view.result.current.drafts.p1?.rev).toBe(9)
  })

  it("sends the title alongside the content", async () => {
    const spy = vi.spyOn(api, "apiPost").mockResolvedValue({ rev: 2 } as never)
    const view = seeded()
    act(() => view.result.current.edit("p1", { content: "c", title: "t" }))
    await act(async () => await view.result.current.save())
    expect(spy.mock.calls[0]?.[1]).toEqual({ rev: 1, content: "c", title: "t" })
  })

  it("saves nothing when nothing changed", async () => {
    const spy = vi.spyOn(api, "apiPost")
    const view = seeded()
    await act(async () => {
      const r = await view.result.current.save()
      expect(r.saved).toBe(0)
    })
    expect(spy).not.toHaveBeenCalled()
  })

  /** A conflict stops the run, and the reported count is the number actually written. */
  it("stops at a conflict and names the page", async () => {
    vi.spyOn(api, "apiPost").mockImplementation(async (path: string) => {
      if (path.endsWith("p1")) return { rev: 2 } as never
      throw conflictError({ content: "theirs", title: "Two", rev: 7 }, 7)
    })
    const view = seeded()
    act(() => {
      view.result.current.edit("p1", { content: "a" })
      view.result.current.edit("p2", { content: "b" })
    })
    await act(async () => {
      const r = await view.result.current.save()
      expect(r).toEqual({ saved: 1, conflictedPageId: "p2" })
    })
    expect(view.result.current.conflict?.pageId).toBe("p2")
    // The page that went through first is saved; the other is still pending.
    await waitFor(() => expect(view.result.current.dirtyIds).toEqual(["p2"]))
  })

  it("takes their version, discarding the local edit", async () => {
    vi.spyOn(api, "apiPost").mockRejectedValue(conflictError({ content: "theirs", rev: 7 }, 7))
    const view = seeded()
    act(() => view.result.current.edit("p1", { content: "mine" }))
    await act(async () => await view.result.current.save())
    act(() => view.result.current.takeTheirs())
    expect(view.result.current.drafts.p1?.content).toBe("theirs")
    expect(view.result.current.drafts.p1?.rev).toBe(7)
    expect(view.result.current.dirtyIds).toEqual([])
  })

  /** Regression: the draft of a deleted page stayed dirty, so every later save posted to it, got a 404 and never reached the other pages. */
  it("forgets a dropped page, so a save goes on to the others", async () => {
    const spy = vi.spyOn(api, "apiPost").mockResolvedValue({ rev: 9 } as never)
    const view = seeded()
    act(() => view.result.current.edit("p1", { content: "gone" }))
    act(() => view.result.current.edit("p2", { content: "kept" }))
    act(() => view.result.current.drop("p1"))
    await act(async () => await view.result.current.save())
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0]?.[0]).toContain("/pages/p2")
    expect(view.result.current.dirtyIds).toEqual([])
  })

  it("keeps mine by rebasing onto their revision", async () => {
    vi.spyOn(api, "apiPost").mockRejectedValue(conflictError({ content: "theirs", rev: 7 }, 7))
    const view = seeded()
    act(() => view.result.current.edit("p1", { content: "mine" }))
    await act(async () => await view.result.current.save())
    act(() => view.result.current.keepMine())
    expect(view.result.current.drafts.p1?.content).toBe("mine")
    expect(view.result.current.drafts.p1?.rev).toBe(7)
    // Still pending, so the next Save writes it over theirs.
    expect(view.result.current.dirtyIds).toEqual(["p1"])
  })
})
