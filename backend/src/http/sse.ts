import type { Context } from "hono"
import { streamSSE } from "hono/streaming"

export interface SseMessage {
  event: string
  /** A function is called when the message is written, so a burst of changes sends only the latest state. */
  data: string | (() => string)
}

// Under the idle timeout of common reverse proxies, which would otherwise close a quiet stream.
const HEARTBEAT_MS = 25_000

/** `source` receives `push` and returns its unsubscribe. A message identical to one still queued is dropped. The stream closes after a message for which `isLast` is true. */
export function sseStream(
  c: Context,
  source: (push: (message: SseMessage) => void) => () => void,
  opts: { isLast?: (message: SseMessage) => boolean } = {},
): Response {
  return streamSSE(c, async (stream) => {
    let queue: SseMessage[] = []
    let wake: (() => void) | null = null
    const unsubscribe = source((message) => {
      if (queue.some((q) => q.event === message.event && q.data === message.data)) return
      queue.push(message)
      wake?.()
    })
    stream.onAbort(() => {
      unsubscribe()
      wake?.()
    })

    try {
      while (!stream.aborted) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(done, HEARTBEAT_MS)
            wake = done
            function done(): void {
              clearTimeout(timer)
              wake = null
              resolve()
            }
          })
          if (stream.aborted) break
          if (queue.length === 0) {
            await stream.writeSSE({ event: "ping", data: "" })
            continue
          }
        }
        const batch = queue
        queue = []
        for (const m of batch) {
          await stream.writeSSE({ event: m.event, data: typeof m.data === "string" ? m.data : m.data() })
        }
        if (opts.isLast && batch.some(opts.isLast)) break
      }
    } finally {
      unsubscribe()
    }
  })
}
