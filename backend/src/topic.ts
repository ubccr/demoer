import { logger } from "./debug.js"

export interface Topic<T> {
  subscribe(listener: (value: T) => void): () => void
  emit(value: T): void
}

/** One failing listener does not stop the others. */
export function createTopic<T>(name: string): Topic<T> {
  const listeners = new Set<(value: T) => void>()
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit(value) {
      for (const listener of listeners) {
        try {
          listener(value)
        } catch (err) {
          logger.error({ err, topic: name }, "topic listener threw")
        }
      }
    },
  }
}
