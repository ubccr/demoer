// Minimal fixed-window, per-key, in-memory rate limiter. Per-process only —
// enough to blunt brute force against guessable inputs (invite codes), not a
// substitute for an edge/WAF rate limit in a multi-instance deployment.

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
