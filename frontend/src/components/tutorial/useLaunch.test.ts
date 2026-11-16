import { describe, it, expect, vi, beforeEach } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { useLaunch } from "./useLaunch"
import * as api from "@/lib/api"
import { FakeEventSource } from "@/test/fake-event-source"
import type { SessionResponse } from "@/types"

const session = (over: Partial<SessionResponse> = {}): SessionResponse => ({
  sessionId: "s1",
  services: ["shell"],
  primary: "shell",
  exposedPorts: [],
  proxyConfig: { hostEnabled: false, hostDomain: "localhost", backendPort: 3001, shortSessionId: "s1" },
  status: "running",
  ...over,
})

describe("useLaunch", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    FakeEventSource.install()
  })

  it("is ready at once when the session is already running", async () => {
    const post = vi.spyOn(api, "apiPost").mockResolvedValue(session() as never)
    const { result } = renderHook(() => useLaunch("demo"))
    expect(result.current.launch).toEqual({ status: "launching" })
    await waitFor(() => expect(result.current.launch.status).toBe("ready"))
    expect(post).toHaveBeenCalledWith("/sessions", { slug: "demo" })
    expect(FakeEventSource.instances).toHaveLength(0)
  })

  it("follows the launch stream of a new session, then loads it", async () => {
    vi.spyOn(api, "apiPost").mockResolvedValue(session({ status: "creating", services: [] }) as never)
    const get = vi.spyOn(api, "apiFetch").mockResolvedValue(session({ services: ["shell", "db"] }) as never)
    const { result } = renderHook(() => useLaunch("demo"))
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1))
    const stream = FakeEventSource.last
    expect(stream.url).toBe("/api/sessions/s1/launch")

    act(() => stream.emit("progress", { phase: "pulling", message: "Downloading image…" }))
    expect(result.current.launch).toEqual({ status: "launching", message: "Downloading image…" })

    // Two updates for one layer keep one row; another layer adds a row.
    act(() => {
      stream.emit("output", { line: "abc123 Downloading 1MB" })
      stream.emit("output", { line: "abc123 Downloading 9MB" })
      stream.emit("output", { line: "Container demo-shell-1 Started" })
    })
    expect([...result.current.pullLog.values()]).toEqual(["abc123 Downloading 9MB", "Container demo-shell-1 Started"])

    act(() => stream.emit("progress", { phase: "ready", message: "Session ready" }))
    await waitFor(() => expect(result.current.launch.status).toBe("ready"))
    expect(get).toHaveBeenCalledWith("/sessions/s1")
    expect(result.current.launch).toMatchObject({ session: { services: ["shell", "db"] } })
    expect(stream.readyState).toBe(FakeEventSource.CLOSED)
  })

  it("shows the server's message when the launch fails on the stream", async () => {
    vi.spyOn(api, "apiPost").mockResolvedValue(session({ status: "creating" }) as never)
    const { result } = renderHook(() => useLaunch("demo"))
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1))
    act(() => FakeEventSource.last.emit("progress", { phase: "error", message: "This tutorial has no service with a terminal" }))
    await waitFor(() => expect(result.current.launch).toEqual({ status: "error", message: "This tutorial has no service with a terminal" }))
  })

  it("fails when the stream is refused", async () => {
    vi.spyOn(api, "apiPost").mockResolvedValue(session({ status: "creating" }) as never)
    const { result } = renderHook(() => useLaunch("demo"))
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1))
    act(() => FakeEventSource.last.fail())
    await waitFor(() => expect(result.current.launch).toEqual({ status: "error", message: "Failed to start session" }))
  })

  it("shows the server's reason when the request itself is refused", async () => {
    const refused = new api.ApiError("/sessions", new Response(null, { status: 409 }), "You have 5 tutorials open (limit 5).", null)
    vi.spyOn(api, "apiPost").mockRejectedValue(refused)
    const { result } = renderHook(() => useLaunch("demo"))
    await waitFor(() => expect(result.current.launch).toEqual({ status: "error", message: "You have 5 tutorials open (limit 5)." }))
  })

  it("launches again on relaunch and bumps the generation", async () => {
    const post = vi.spyOn(api, "apiPost").mockResolvedValue(session() as never)
    const { result } = renderHook(() => useLaunch("demo"))
    await waitFor(() => expect(result.current.launch.status).toBe("ready"))
    act(() => result.current.relaunch())
    expect(result.current.launch.status).toBe("launching")
    await waitFor(() => expect(result.current.launch.status).toBe("ready"))
    expect(post).toHaveBeenCalledTimes(2)
    expect(result.current.generation).toBe(1)
  })

  it("ignores the result of a launch it has been unmounted from", async () => {
    let resolve!: (s: SessionResponse) => void
    vi.spyOn(api, "apiPost").mockReturnValue(new Promise((r) => (resolve = r)) as never)
    const { result, unmount } = renderHook(() => useLaunch("demo"))
    unmount()
    await act(async () => resolve(session()))
    expect(result.current.launch.status).toBe("launching")
  })
})
