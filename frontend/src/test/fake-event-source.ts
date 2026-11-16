/** jsdom has no EventSource. This one records every instance so a test can push events into it. */
export class FakeEventSource {
  static instances: FakeEventSource[] = []
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2

  readyState = FakeEventSource.OPEN
  onerror: (() => void) | null = null
  private listeners = new Map<string, Set<(e: MessageEvent<string>) => void>>()

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this)
  }

  static install(): void {
    FakeEventSource.instances = []
    globalThis.EventSource = FakeEventSource as unknown as typeof EventSource
  }

  static get last(): FakeEventSource {
    const last = FakeEventSource.instances.at(-1)
    if (!last) throw new Error("no EventSource was opened")
    return last
  }

  addEventListener(event: string, listener: (e: MessageEvent<string>) => void): void {
    let set = this.listeners.get(event)
    if (!set) this.listeners.set(event, (set = new Set()))
    set.add(listener)
  }

  removeEventListener(event: string, listener: (e: MessageEvent<string>) => void): void {
    this.listeners.get(event)?.delete(listener)
  }

  close(): void {
    this.readyState = FakeEventSource.CLOSED
  }

  emit(event: string, data: unknown): void {
    const text = typeof data === "string" ? data : JSON.stringify(data)
    for (const listener of this.listeners.get(event) ?? []) listener({ data: text } as MessageEvent<string>)
  }

  /** What the browser does when the server refuses the stream. */
  fail(): void {
    this.readyState = FakeEventSource.CLOSED
    this.onerror?.()
  }
}
