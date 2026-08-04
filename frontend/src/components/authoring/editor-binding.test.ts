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
  /**
   * Regression test.
   *
   * The compose editor passes autosaveMs: 0 to mean "saved explicitly, by the
   * button". `0 ?? DEFAULT` is 0, not the default, so the debounce became
   * setTimeout(fn, 0) and every keystroke posted a save — against a route
   * limited to 30 a minute, and one that pops a dialog when the lint refuses.
   */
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

  /**
   * Regression test.
   *
   * The compose file is checked on the server, on save. An author who opens a
   * tutorial imported from disk with an error in it has typed nothing, so the
   * save was dropped here before it was sent: no request, no 422, and so no
   * dialog offering an admin the override. The button appeared to do nothing.
   */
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
