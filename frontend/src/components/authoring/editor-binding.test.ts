import { describe, it, expect, vi } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useRevisionBinding } from "./editor-binding"

function bind(autosaveMs: number | undefined, save = vi.fn(async () => 2)) {
  const view = renderHook(() =>
    useRevisionBinding({
      docKey: "doc-1",
      initialDoc: "start",
      initialRev: 1,
      save,
      readConflictDoc: (c) => String(c.text ?? ""),
      autosaveMs,
    }),
  )
  return { view, save }
}

describe("useRevisionBinding", () => {
  /** Regression: `0 ?? DEFAULT` is 0, so autosaveMs: 0 became setTimeout(fn, 0) and every keystroke posted a save. */
  it("does not autosave when the interval is zero", async () => {
    const { view, save } = bind(0)
    act(() => view.result.current.onLocalChange("typed a character"))
    // Long enough for a 0ms timer to have fired several times over.
    await new Promise((r) => setTimeout(r, 50))
    expect(save).not.toHaveBeenCalled()
    // The text is still tracked, so an explicit save sends it.
    await act(async () => await view.result.current.save())
    expect(save).toHaveBeenCalledWith("typed a character", 1)
  })

  /** Regression: an unforced save of an untouched document was dropped before it was sent, so server-side checks never ran and the button appeared to do nothing. */
  it("sends an explicit forced save even when nothing was typed", async () => {
    const { view, save } = bind(0)
    await act(async () => await view.result.current.save())
    expect(save).not.toHaveBeenCalled()
    await act(async () => await view.result.current.save({ force: true }))
    expect(save).toHaveBeenCalledWith("start", 1)
  })

  it("still autosaves when given a positive interval", async () => {
    const { view, save } = bind(10)
    act(() => view.result.current.onLocalChange("typed"))
    await waitFor(() => expect(save).toHaveBeenCalledWith("typed", 1))
  })

  it("defaults to autosaving when no interval is given", async () => {
    const { view, save } = bind(undefined)
    act(() => view.result.current.onLocalChange("typed"))
    await waitFor(() => expect(save).toHaveBeenCalled(), { timeout: 3000 })
  })
})
