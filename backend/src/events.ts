import { inArray } from "drizzle-orm"
import { db, schema } from "./db/index.js"

// In memory on purpose: persisting would add a row insert to hot paths such as every idle-sweep pause. Names are resolved at read time because stored names go stale.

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
  // Epoch milliseconds.
  at: number
  type: ActivityEventType
  userId?: string
  sessionId?: string
  slug?: string
  // Optional freeform note (e.g. why a session stopped).
  detail?: string
}

export interface EnrichedEvent extends ActivityEvent {
  userName: string | null
  userRole: string | null
}

// About a day of activity for a class-sized deployment.
const MAX_EVENTS = 2000

const events: ActivityEvent[] = []
let nextId = 1

export function recordEvent(e: Omit<ActivityEvent, "id" | "at">): void {
  events.push({ id: nextId++, at: Date.now(), ...e })
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS)
}

// Newest first.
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
