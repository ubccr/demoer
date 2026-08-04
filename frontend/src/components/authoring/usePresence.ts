import { useEffect, useRef, useState } from "react"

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

/**
 * Who else has this tutorial open, and where they are in it.
 *
 * One EventSource per tutorial carrying every document, not one per page:
 * browsers allow roughly six connections per origin and the sidebar already
 * holds one open for session events.
 */
export function usePresence(slug: string, doc: string): PresenceMap {
  const [peers, setPeers] = useState<PresenceMap>({})
  // The current document is read by the heartbeat timer, which must not be torn
  // down and rebuilt every time the author switches page.
  const docRef = useRef(doc)
  docRef.current = doc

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

    const beat = () => {
      // keepalive lets the final beat survive the page unloading.
      void fetch(`/api/authoring/tutorials/${slug}/presence`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ doc: docRef.current }),
        keepalive: true,
      }).catch(() => {})
    }
    beat()
    const timer = setInterval(beat, HEARTBEAT_MS)

    return () => {
      clearInterval(timer)
      source.close()
      // Say goodbye so other viewers lose the avatar at once rather than after
      // the 45s TTL expires.
      void fetch(`/api/authoring/tutorials/${slug}/presence`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leaving: true }),
        keepalive: true,
      }).catch(() => {})
    }
  }, [slug])

  // Announce a document change immediately instead of waiting for the next beat.
  useEffect(() => {
    void fetch(`/api/authoring/tutorials/${slug}/presence`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doc }),
      keepalive: true,
    }).catch(() => {})
  }, [slug, doc])

  return peers
}
