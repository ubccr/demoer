import { useEffect, useState } from "react"

export interface PresencePeer {
  userId: string
  name: string
  color: string
  doc: string
  at: number
}

/** Peers grouped by document key: "config" | "compose" | "images" | "page:<id>". */
export type PresenceMap = Record<string, PresencePeer[]>

const HEARTBEAT_MS = 15_000

/** One EventSource per tutorial, not per page: browsers allow about six connections per origin and the sidebar already holds one. */
export function usePresence(slug: string, doc: string): PresenceMap {
  const [peers, setPeers] = useState<PresenceMap>({})

  useEffect(() => {
    const source = new EventSource(`/api/authoring/tutorials/${slug}/presence/events`, {
      withCredentials: true,
    })
    source.addEventListener("presence", (e) => {
      try {
        setPeers(JSON.parse((e as MessageEvent).data) as PresenceMap)
      } catch {
        // A truncated frame is not worth tearing the stream down for.
      }
    })
    return () => {
      source.close()
      // Say goodbye so other viewers lose the avatar at once rather than after the 45s TTL expires.
      post(slug, { leaving: true })
    }
  }, [slug])

  // Restarting the timer on a document change also announces the new document at once.
  useEffect(() => {
    post(slug, { doc })
    const timer = setInterval(() => post(slug, { doc }), HEARTBEAT_MS)
    return () => clearInterval(timer)
  }, [slug, doc])

  return peers
}

function post(slug: string, body: { doc: string } | { leaving: true }): void {
  // keepalive lets the final message survive the page unloading.
  void fetch(`/api/authoring/tutorials/${slug}/presence`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => {})
}
