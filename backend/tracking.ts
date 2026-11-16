import { and, eq, isNull, notInArray } from "drizzle-orm"
import { db, schema } from "./db/index.js"

const { tutorialSession, liveSession } = schema

// Separate from sessions.ts and classes.ts so both can write tutorial_session rows without a circular import.
export async function recordTutorialStart(p: {
  classId: string
  userId: string
  slug: string
  liveSessionId: string
}): Promise<void> {
  await db.insert(tutorialSession).values(p)
}

export async function markTutorialEnded(liveSessionId: string): Promise<void> {
  await db
    .update(tutorialSession)
    .set({ endedAt: new Date() })
    .where(and(eq(tutorialSession.liveSessionId, liveSessionId), isNull(tutorialSession.endedAt)))
}

// Must run after rehydrateSessions has reconciled live_session against Docker.
export async function closeStaleOpenTutorialSessions(): Promise<void> {
  const surviving = await db.select({ id: liveSession.id }).from(liveSession)
  const ids = surviving.map((r) => r.id)
  await db
    .update(tutorialSession)
    .set({ endedAt: new Date() })
    .where(
      ids.length === 0
        ? isNull(tutorialSession.endedAt)
        : and(isNull(tutorialSession.endedAt), notInArray(tutorialSession.liveSessionId, ids)),
    )
}
