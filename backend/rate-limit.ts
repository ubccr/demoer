// Per-process and in-memory: it blunts brute force on guessable inputs but does not replace an edge rate limit when there are several instances.

export interface RateLimiterOptions {
  windowMs: number
  max: number
}

export type RateLimiter = (key: string) => boolean

export function createRateLimiter({ windowMs, max }: RateLimiterOptions): RateLimiter {
  const hits = new Map<string, { count: number; resetAt: number }>()
  // Sweep expired entries occasionally so abandoned keys can't accumulate.
  let nextSweepAt = Date.now() + windowMs

  return function isAllowed(key: string): boolean {
    const now = Date.now()
    if (now >= nextSweepAt) {
      for (const [k, v] of hits) {
        if (v.resetAt <= now) hits.delete(k)
      }
      nextSweepAt = now + windowMs
    }

    const entry = hits.get(key)
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs })
      return true
    }
    entry.count++
    return entry.count <= max
  }
}
