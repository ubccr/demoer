import { useEffect, useState } from "react"
import { ApiError, apiFetch, apiPost } from "@/lib/api"
import type { SessionResponse } from "@/types"

export type LaunchState =
  | { status: "launching"; message?: string }
  | { status: "ready"; session: SessionResponse }
  | { status: "error"; message: string }

// One row per layer, keyed by its leading id, so progress updates rewrite in place like the docker CLI.
function pullKey(line: string): string {
  const parts = line.split(/\s+/)
  const first = parts[0] ?? line
  if (/^(Container|Network|Volume|Image)$/i.test(first) && parts[1]) return `${first} ${parts[1]}`
  return first
}

/** Resolves when the session is ready and rejects with the server's message when the launch fails. The server replays the stream from the start, so a late or reconnecting client misses nothing. */
function followLaunch(
  sessionId: string,
  onMessage: (message: string) => void,
  onOutput: (line: string) => void,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const es = new EventSource(`/api/sessions/${sessionId}/launch`, { withCredentials: true })
    const finish = (settle: () => void) => {
      es.close()
      settle()
    }
    signal.addEventListener("abort", () => finish(resolve))
    es.addEventListener("progress", (e) => {
      const ev = JSON.parse((e as MessageEvent<string>).data) as { phase: string; message: string }
      if (ev.phase === "ready") finish(resolve)
      else if (ev.phase === "error") finish(() => reject(new Error(ev.message)))
      else onMessage(ev.message)
    })
    es.addEventListener("output", (e) => {
      onOutput((JSON.parse((e as MessageEvent<string>).data) as { line: string }).line)
    })
    // The browser retries a dropped stream itself; CLOSED means it gave up, as it does on a 404.
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) finish(() => reject(new Error("Failed to start session")))
    }
  })
}

/** Starts the tutorial's session, or returns the one already running: the server keeps one session per user and tutorial. `relaunch` runs it again, after a reset. */
export function useLaunch(slug: string) {
  const [launch, setLaunch] = useState<LaunchState>({ status: "launching" })
  const [pullLog, setPullLog] = useState<Map<string, string>>(() => new Map())
  const [generation, setGeneration] = useState(0)

  useEffect(() => {
    const abort = new AbortController()
    setLaunch({ status: "launching" })
    setPullLog(new Map())

    const run = async () => {
      let session = await apiPost<SessionResponse>("/sessions", { slug })
      if (session.status === "creating") {
        await followLaunch(
          session.sessionId,
          (message) => setLaunch({ status: "launching", message }),
          (line) => setPullLog((prev) => new Map(prev).set(pullKey(line), line)),
          abort.signal,
        )
        if (abort.signal.aborted) return
        session = await apiFetch<SessionResponse>(`/sessions/${session.sessionId}`)
      }
      if (!abort.signal.aborted) setLaunch({ status: "ready", session })
    }

    run().catch((err: unknown) => {
      if (abort.signal.aborted) return
      const message =
        (err instanceof ApiError ? err.serverMessage : err instanceof Error ? err.message : null) ??
        "Failed to start session"
      setLaunch({ status: "error", message })
    })
    return () => abort.abort()
  }, [slug, generation])

  return {
    launch,
    pullLog,
    generation,
    relaunch: () => setGeneration((g) => g + 1),
    fail: (message: string) => setLaunch({ status: "error", message }),
  }
}
