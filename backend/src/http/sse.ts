// A signal that fires between waits is remembered, so no event is lost while the loop is writing.

export interface WakeLatch {
  signal(): void
  /** Resolves on the next signal() or after timeoutMs, whichever comes first. */
  wait(timeoutMs: number): Promise<void>
}

export function createWakeLatch(): WakeLatch {
  let wake: (() => void) | null = null
  let signaled = false

  return {
    signal(): void {
      signaled = true
      wake?.()
    },
    async wait(timeoutMs: number): Promise<void> {
      if (signaled) {
        signaled = false
        return
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(finish, timeoutMs)
        wake = finish
        function finish(): void {
          clearTimeout(timer)
          wake = null
          resolve()
        }
      })
      signaled = false
    },
  }
}
