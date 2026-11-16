import { describe, it, expect, vi, beforeEach } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { useTerminalTabs } from "./useTerminalTabs"
import * as api from "@/lib/api"
import { FakeEventSource } from "@/test/fake-event-source"
import type { SessionResponse } from "@/types"

const session: SessionResponse = {
  sessionId: "s1",
  services: ["app", "db"],
  primary: "app",
  exposedPorts: [],
  proxyConfig: { hostEnabled: false, hostDomain: "localhost", backendPort: 3001, shortSessionId: "s1" },
  status: "running",
}

/** What GET /sessions/:id/terminals returns; tests replace it to play the server. */
let serverTerminals: { termId: string; service: string }[]

function render(preferred?: string) {
  return renderHook(({ generation }) => useTerminalTabs(session, generation, preferred), { initialProps: { generation: 0 } })
}
const labels = (r: { current: ReturnType<typeof useTerminalTabs> }) => r.current.tabs.map((t) => t.label)
const serverReports = async () => {
  await act(async () => FakeEventSource.last.emit("terminals", "s1"))
}

describe("useTerminalTabs", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    FakeEventSource.install()
    serverTerminals = []
    vi.spyOn(api, "apiFetch").mockImplementation(async () => ({ terminals: serverTerminals }) as never)
    vi.spyOn(api, "apiPost").mockResolvedValue({ ok: true } as never)
  })

  it("has one fixed tab per service and selects the first, or the preferred one", () => {
    const { result } = render()
    expect(result.current.tabs).toMatchObject([
      { id: "app", closable: false },
      { id: "db", closable: false },
    ])
    expect(result.current.selectedTab).toBe("app")
    expect(render("db").result.current.selectedTab).toBe("db")
    expect(render("gone").result.current.selectedTab).toBe("app")
  })

  it("adds numbered shells per service, selects the new one and marks it for focus", () => {
    const { result } = render()
    act(() => result.current.addTab("app"))
    act(() => result.current.addTab("db"))
    act(() => result.current.addTab("app"))
    expect(labels(result)).toEqual(["app", "db", "app (2)", "db (2)", "app (3)"])
    const added = result.current.tabs.at(-1)!
    expect(added.closable).toBe(true)
    expect(result.current.selectedTab).toBe(added.id)
    expect(result.current.focusTabId).toBe(added.id)
  })

  it("closes a shell on the server and falls back to the first tab", () => {
    const { result } = render()
    act(() => result.current.addTab("app"))
    const id = result.current.tabs.at(-1)!.id
    act(() => result.current.closeTab(id))
    expect(labels(result)).toEqual(["app", "db"])
    expect(result.current.selectedTab).toBe("app")
    expect(api.apiPost).toHaveBeenCalledWith(`/sessions/s1/terminals/${id}/close`)
  })

  it("adopts shells the server knows and this tab does not", async () => {
    serverTerminals = [{ termId: "app", service: "app" }, { termId: "other-tab-shell", service: "db" }]
    const { result } = render()
    await waitFor(() => expect(labels(result)).toEqual(["app", "db", "db (2)"]))
    expect(result.current.tabs.at(-1)).toMatchObject({ id: "other-tab-shell", closable: true })
  })

  it("keeps a new tab the server has not seen yet, and drops it once the server has seen it and lost it", async () => {
    const { result } = render()
    await waitFor(() => expect(api.apiFetch).toHaveBeenCalled())
    act(() => result.current.addTab("app"))
    const id = result.current.tabs.at(-1)!.id

    // The tab exists before its shell does.
    await serverReports()
    expect(labels(result)).toContain("app (2)")

    serverTerminals = [{ termId: id, service: "app" }]
    await serverReports()
    serverTerminals = []
    await serverReports()
    await waitFor(() => expect(labels(result)).toEqual(["app", "db"]))
  })

  it("ignores terminal events for other sessions", async () => {
    render()
    await waitFor(() => expect(api.apiFetch).toHaveBeenCalledTimes(1))
    await act(async () => FakeEventSource.last.emit("terminals", "another-session"))
    expect(api.apiFetch).toHaveBeenCalledTimes(1)
  })

  it("removes an extra tab whose shell ended and keeps a base tab", () => {
    const { result } = render()
    act(() => result.current.addTab("app"))
    const id = result.current.tabs.at(-1)!.id
    act(() => result.current.reportStatus(id)("ended"))
    act(() => result.current.reportStatus("app")("ended"))
    expect(labels(result)).toEqual(["app", "db"])
  })

  it("summarises the connection states, surfacing a reconnect over a healthy tab", () => {
    const { result } = render()
    expect(result.current.connState).toBeUndefined()
    act(() => result.current.reportStatus("app")("connecting"))
    expect(result.current.connState).toBe("connecting")
    act(() => result.current.reportStatus("app")("open"))
    act(() => result.current.reportStatus("db")("dead"))
    expect(result.current.connState).toBe("open")
    act(() => result.current.reportStatus("db")("reconnecting"))
    expect(result.current.connState).toBe("reconnecting")
    act(() => result.current.reportStatus("db")("closed"))
    act(() => result.current.reportStatus("app")("closed"))
    expect(result.current.connState).toBe("closed")
  })

  it("forgets extra shells and connection states when the containers were recreated", () => {
    const { result, rerender } = render()
    act(() => result.current.addTab("app"))
    act(() => result.current.reportStatus("app")("open"))
    rerender({ generation: 1 })
    expect(labels(result)).toEqual(["app", "db"])
    expect(result.current.connState).toBeUndefined()
  })
})
