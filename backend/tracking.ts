import { and, eq, isNull, notInArray } from "drizzle-orm"
import { db, schema } from "./db/index.js"

const { tutorialSession, liveSession } = schema

// Records a tutorial launch by a class student. Kept separate from sessions.ts
// and classes.ts so both can write tutorial_session rows without a circular import.
export async function recordTutorialStart(p: {
  classId: string
  userId: string
  slug: string
  liveSessionId: string
}): Promise<void> {
  await db.insert(tutorialSession).values(p)
}

// Marks the tutorial_session(s) for a live terminal session as ended.
export async function markTutorialEnded(liveSessionId: string): Promise<void> {
  await db
    .update(tutorialSession)
    .set({ endedAt: new Date() })
    .where(and(eq(tutorialSession.liveSessionId, liveSessionId), isNull(tutorialSession.endedAt)))
}

// On startup (after rehydrateSessions has reconciled live_session against
// Docker), close any still-open tutorial_session rows whose live session no
// longer exists. Sessions that survived the restart keep their open history.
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
