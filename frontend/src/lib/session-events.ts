type SessionEvent = "sessions" | "terminals"

// One stream for the whole tab, however many components listen: browsers allow about six connections per origin.
let source: EventSource | null = null
let subscribers = 0

/** "sessions" fires when the caller's session list changes; "terminals" carries the id of a session whose terminal list changed. */
export function subscribeSessionEvents(event: SessionEvent, handler: (data: string) => void): () => void {
  source ??= new EventSource("/api/sessions/events", { withCredentials: true })
  subscribers++
  const stream = source
  const listener = (e: MessageEvent<string>) => handler(e.data)
  stream.addEventListener(event, listener)
  return () => {
    stream.removeEventListener(event, listener)
    if (--subscribers === 0) {
      stream.close()
      source = null
    }
  }
}
