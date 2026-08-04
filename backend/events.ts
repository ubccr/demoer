import { inArray } from "drizzle-orm"
import { db, schema } from "./db/index.js"

// In-memory activity log. Records what users are doing across the app — joining,
// launching tutorials, and the pause/stop/reset/delete lifecycle transitions —
// as a flat, time-ordered stream for the admin events page. Deliberately NOT
// persisted: it's an operational trace, cheap to lose on restart, and keeping it
// out of the DB avoids write amplification on hot paths (every idle-sweep pause
// would otherwise be a row insert).
//
// Recording is pure and dependency-free so any module can call it without an
// import cycle. Name resolution is deferred to read time (getRecentEvents),
// where the user table is joined once per request rather than stored per event
// (names would go stale, and most events never get read).

export type ActivityEventType =
  | "user.join"
  | "tutorial.start"
  | "tutorial.ready"
  | "tutorial.resume"
  | "tutorial.pause"
  | "tutorial.stop"
  | "tutorial.reset"
  | "tutorial.delete"
  // Authoring. `slug` names the tutorial being edited rather than one being run.
  | "tutorial.create"
  | "tutorial.update"
  | "tutorial.publish"
  | "tutorial.unpublish"
  | "compose.save"
  | "asset.upload"
  | "asset.delete"

export interface ActivityEvent {
  id: number
  // Epoch milliseconds. The client renders both absolute and relative time.
  at: number
  type: ActivityEventType
  userId?: string
  sessionId?: string
  slug?: string
  // Optional freeform note (e.g. why a session stopped).
  detail?: string
}

// An event with the owning user resolved, as returned to the admin UI.
export interface EnrichedEvent extends ActivityEvent {
  userName: string | null
  userRole: string | null
}

// Ring capacity. ~2k events comfortably covers a day of activity for a class-
// sized deployment; older events fall off the front.
const MAX_EVENTS = 2000

const events: ActivityEvent[] = []
let nextId = 1

export function recordEvent(e: Omit<ActivityEvent, "id" | "at">): void {
  events.push({ id: nextId++, at: Date.now(), ...e })
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS)
}

// Newest first, with owning-user name/role resolved in a single query. The
// table on the client can re-sort freely; this is just a sensible default order.
export async function getRecentEvents(): Promise<EnrichedEvent[]> {
  const ordered = events.slice().reverse()

  const userIds = [...new Set(ordered.map((e) => e.userId).filter((id): id is string => !!id))]
  const userMap = new Map<string, { name: string; role: string }>()
  if (userIds.length > 0) {
    const rows = await db
      .select({ id: schema.user.id, name: schema.user.name, role: schema.user.role })
      .from(schema.user)
      .where(inArray(schema.user.id, userIds))
    for (const r of rows) userMap.set(r.id, { name: r.name, role: r.role })
  }

  return ordered.map((e) => {
    const u = e.userId ? userMap.get(e.userId) : undefined
    return { ...e, userName: u?.name ?? null, userRole: u?.role ?? null }
  })
}
