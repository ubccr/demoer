import { logger } from "./debug.js"

/**
 * Who is looking at which authoring document.
 *
 * Deliberately in memory rather than a table: a peer's whole lifetime is one
 * 45-second TTL, so persisting heartbeats would be pure WAL churn for data that
 * is worthless a minute later. The same reasoning as sessions.ts and
 * terminals.ts, which also keep their live state in a Map.
 *
 * Per-process, like the rate limiters — with several backend instances behind a
 * load balancer, each would show only its own share of the peers.
 */

export interface Peer {
  userId: string
  name: string
  /** Stable colour for this user, so an avatar does not change on reconnect. */
  color: string
  /** Which document: "config", "compose", "images", or "page:<id>". */
  doc: string
  at: number
}

export const PEER_TTL_MS = 45_000
const SWEEP_INTERVAL_MS = 15_000

// slug -> userId -> Peer. One entry per user, because a person edits one
// document at a time; moving between documents replaces their entry.
const bySlug = new Map<string, Map<string, Peer>>()
const listeners = new Set<(slug: string) => void>()

// Eight well-separated hues. Picked by hashing the user id so the same person
// keeps the same colour across reconnects and across other viewers' screens —
// which is also what a CRDT awareness cursor would need later.
const COLORS = [
  "#ef4444", "#f97316", "#eab308", "#22c55e",
  "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899",
]

export function colorForUser(userId: string): string {
  let h = 0
  for (let i = 0; i < userId.length; i++) h = (h * 31 + userId.charCodeAt(i)) | 0
  return COLORS[Math.abs(h) % COLORS.length]!
}

function notify(slug: string): void {
  for (const fn of listeners) {
    try {
      fn(slug)
    } catch (err) {
      logger.error({ err }, "presence listener failed")
    }
  }
}

export function heartbeat(slug: string, userId: string, name: string, doc: string): void {
  let peers = bySlug.get(slug)
  if (!peers) {
    peers = new Map()
    bySlug.set(slug, peers)
  }
  const existing = peers.get(userId)
  peers.set(userId, { userId, name, color: colorForUser(userId), doc, at: Date.now() })
  // Only wake other viewers when something they can see changed. A plain
  // keep-alive on the same document is not worth a broadcast.
  if (!existing || existing.doc !== doc) notify(slug)
}

export function leave(slug: string, userId: string): void {
  const peers = bySlug.get(slug)
  if (!peers?.delete(userId)) return
  if (peers.size === 0) bySlug.delete(slug)
  notify(slug)
}

/** Live peers for a tutorial, grouped by document. */
export function snapshot(slug: string): Record<string, Peer[]> {
  const peers = bySlug.get(slug)
  const out: Record<string, Peer[]> = {}
  if (!peers) return out
  const cutoff = Date.now() - PEER_TTL_MS
  for (const p of peers.values()) {
    if (p.at < cutoff) continue
    ;(out[p.doc] ??= []).push(p)
  }
  return out
}

export function subscribePresence(fn: (slug: string) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Drop peers that stopped sending heartbeats (closed tab, lost network). */
export function sweepPresence(): void {
  const cutoff = Date.now() - PEER_TTL_MS
  for (const [slug, peers] of bySlug) {
    let removed = false
    for (const [userId, p] of peers) {
      if (p.at < cutoff) {
        peers.delete(userId)
        removed = true
      }
    }
    if (peers.size === 0) bySlug.delete(slug)
    if (removed) notify(slug)
  }
}

export function startPresenceSweeper(): ReturnType<typeof setInterval> {
  const timer = setInterval(sweepPresence, SWEEP_INTERVAL_MS)
  timer.unref?.()
  return timer
}

/** Test seam: forget everything. */
export function resetPresence(): void {
  bySlug.clear()
}
