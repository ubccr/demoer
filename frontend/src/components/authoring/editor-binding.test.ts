import { describe, it, expect, vi } from "vitest"
import { renderHook, act } from "@testing-library/react"
import { useRevisionBinding } from "./editor-binding"

function bind(save = vi.fn(async () => 2)) {
  const view = renderHook(() =>
    useRevisionBinding({
      initialDoc: "start",
      initialRev: 1,
      save,
      readConflictDoc: (c) => String(c.text ?? ""),
    }),
  )
  return { view, save }
}

describe("useRevisionBinding", () => {
  /** Regression: a compose file was saved by typing, and again by leaving the tab, although every save decides what runs on the host. */
  it("saves only when asked, not on a change or on unmount", async () => {
    const { view, save } = bind()
    act(() => view.result.current.onChange("typed a character"))
    await new Promise((r) => setTimeout(r, 50))
    expect(view.result.current.dirty).toBe(true)
    view.unmount()
    expect(save).not.toHaveBeenCalled()
  })

  it("sends the current text at the current revision, then the next one", async () => {
    const { view, save } = bind()
    act(() => view.result.current.onChange("first"))
    await act(async () => await view.result.current.save())
    expect(save).toHaveBeenLastCalledWith("first", 1)
    expect(view.result.current.dirty).toBe(false)
    act(() => view.result.current.onChange("second"))
    await act(async () => await view.result.current.save())
    expect(save).toHaveBeenLastCalledWith("second", 2)
  })

  /** Regression: an unforced save of an untouched document was dropped before it was sent, so server-side checks never ran and the button appeared to do nothing. */
  it("sends an explicit forced save even when nothing was typed", async () => {
    const { view, save } = bind()
    await act(async () => await view.result.current.save())
    expect(save).not.toHaveBeenCalled()
    await act(async () => await view.result.current.save({ force: true }))
    expect(save).toHaveBeenCalledWith("start", 1)
  })

  it("stays dirty when a save fails", async () => {
    const { view } = bind(vi.fn(async () => Promise.reject(new Error("nope"))))
    act(() => view.result.current.onChange("typed"))
    await act(async () => await view.result.current.save())
    expect(view.result.current.status).toBe("error")
    expect(view.result.current.dirty).toBe(true)
  })
})
