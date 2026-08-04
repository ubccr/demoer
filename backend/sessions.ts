import { and, eq } from "drizzle-orm"
import {
  composeUp,
  composeDown,
  getSessionContainers,
  getContainerPublishedPorts,
  getSessionDockerStatus,
  removeDemoerProject,
  listDemoerSessionIds,
  pauseSessionContainers,
  unpauseSessionContainers,
  stopSessionContainers,
  startSessionContainers,
} from "./docker.js"
import { killSessionTerminals } from "./terminals.js"
import { db, schema } from "./db/index.js"
import { markTutorialEnded } from "./tracking.js"
import { recordEvent } from "./events.js"
import { sessionLog as log } from "./debug.js"
import type { PendingSession, ExposedPort, SessionStatusValue } from "./types.js"

export type { PendingSession, SessionStatusValue }

const { liveSession } = schema

// Hot in-memory view of a durable live_session row. Holds the live Docker
// container map + port cache (not persisted — re-derived from Docker) plus a
// terminal refCount. The live_session table is the source of truth that
// survives restarts; this Map is rebuilt from it on boot (rehydrateSessions).
interface Runtime extends PendingSession {
  status: SessionStatusValue
  refCount: number
  lastActiveAt: number
}

const sessions = new Map<string, Runtime>()

// --- live-update event bus ---
//
// Fired whenever a user's set of sessions changes (created, deleted, or a
// running/suspended/stopped transition). The SSE endpoint subscribes and pushes
// to that user's connected clients so the sidebar updates without polling.
type SessionEventListener = (userId: string) => void
const sessionListeners = new Set<SessionEventListener>()

export function subscribeSessionEvents(fn: SessionEventListener): () => void {
  sessionListeners.add(fn)
  return () => sessionListeners.delete(fn)
}

function emitSessionChange(userId: string | undefined): void {
  if (!userId) return
  for (const fn of sessionListeners) {
    try {
      fn(userId)
    } catch (err) {
      log.error({ err }, "session event listener threw")
    }
  }
}

// Idle tiers (see .env). IDLE: running → suspended (pause). STOP: suspended →
// stopped (docker stop); 0/blank disables the second tier entirely.
const IDLE_MS = (Number(process.env.SESSION_IDLE_TIMEOUT_MINUTES) || 30) * 60_000
const STOP_MIN = Number(process.env.SESSION_STOP_TIMEOUT_MINUTES) || 0
const STOP_MS = STOP_MIN > 0 ? STOP_MIN * 60_000 : 0

// --- persistence helpers ---

async function persistStatus(id: string, status: SessionStatusValue): Promise<void> {
  try {
    await db.update(liveSession).set({ status }).where(eq(liveSession.id, id))
  } catch (err) {
    log.error({ err, id, status }, "persistStatus failed")
  }
}

async function persistActivity(id: string, lastActiveAt: number): Promise<void> {
  await db
    .update(liveSession)
    .set({ lastActiveAt: new Date(lastActiveAt) })
    .where(eq(liveSession.id, id))
}

// Persist the 1-based tutorial page the reader is viewing. Surfaced on the admin
// status page; a no-op if the session row is gone (torn down mid-navigation).
export async function setSessionPage(id: string, page: number): Promise<void> {
  await db.update(liveSession).set({ currentPage: page }).where(eq(liveSession.id, id))
}

// Drop every cached host binding for a session.
//
// portCache/protocolCache map a container port to the *host* port it is currently
// published on. That binding is only valid while the container is running: Docker
// assigns ephemeral host ports at start time, so a stop/start gives a container a
// new one — and frees the old one for a different session's container to claim.
// A cache entry that outlives the container it describes therefore points the
// proxy at another tenant. Call this from every transition that can rebind ports.
function invalidatePorts(rt: PendingSession): void {
  rt.portCache.clear()
  rt.protocolCache.clear()
}

// Discover published container ports for a freshly (re)created session.
export async function discoverExposedPorts(containers: Map<string, string>): Promise<ExposedPort[]> {
  const exposedPorts: ExposedPort[] = []
  for (const [service, containerId] of containers) {
    const ports = await getContainerPublishedPorts(containerId)
    for (const port of ports) exposedPorts.push({ service, port })
  }
  return exposedPorts
}

// --- lifecycle ---

// Create a durable session in the "creating" state: persist the row and register
// the in-memory runtime before containers exist, so the session is visible in the
// sidebar (with a spinner) while images pull. Call markSessionRunning once the
// containers are up. (No unclaimed-delete timer — sessions are only removed by
// deleteSession / class end / student logout.)
export async function createPendingSession(sessionId: string, session: PendingSession): Promise<void> {
  if (!session.userId) throw new Error("createPendingSession requires a userId")
  sessions.set(sessionId, { ...session, status: "creating", refCount: 0, lastActiveAt: Date.now() })
  await db.insert(liveSession).values({
    id: sessionId,
    userId: session.userId,
    classId: session.classId ?? null,
    slug: session.slug,
    composePath: session.composePath,
    primaryService: session.primaryService,
    serviceNames: session.serviceNames,
    shells: Object.fromEntries(session.shells),
    users: Object.fromEntries(session.users),
    workdirs: Object.fromEntries(session.workdirs),
    exposedPorts: session.exposedPorts,
    status: "creating",
  })
  recordEvent({ type: "tutorial.start", userId: session.userId, sessionId, slug: session.slug })
  emitSessionChange(session.userId)
}

// Promote a "creating" session to "running" once its containers are up: record
// the discovered containers + published ports in the runtime and the DB row.
export async function markSessionRunning(
  sessionId: string,
  containers: Map<string, string>,
  exposedPorts: ExposedPort[],
): Promise<void> {
  const rt = sessions.get(sessionId)
  if (!rt) {
    log.warn({ sessionId }, "markSessionRunning: no runtime")
    return
  }
  rt.containers = containers
  rt.exposedPorts = exposedPorts
  invalidatePorts(rt)
  rt.status = "running"
  rt.lastActiveAt = Date.now()
  await db
    .update(liveSession)
    .set({ status: "running", exposedPorts, lastActiveAt: new Date(rt.lastActiveAt) })
    .where(eq(liveSession.id, sessionId))
  recordEvent({ type: "tutorial.ready", userId: rt.userId, sessionId, slug: rt.slug })
  emitSessionChange(rt.userId)
}

// Attach a terminal. Resumes a suspended (unpause) or stopped (start) session
// first, so opening a tutorial transparently brings it back online.
export async function acquireSession(sessionId: string): Promise<PendingSession | undefined> {
  const rt = sessions.get(sessionId)
  if (!rt) return undefined

  // Still pulling images / starting containers — there's nothing to attach to
  // yet. The caller (WS handler) treats undefined as "not ready" and rejects.
  if (rt.status === "creating") {
    log.info({ sessionId }, "acquireSession on session still creating — not ready")
    return undefined
  }

  const wasResumed = rt.status !== "running"
  if (rt.status === "suspended") {
    log.info({ sessionId }, "resuming suspended session (unpause)")
    await unpauseSessionContainers(sessionId)
    rt.status = "running"
    await persistStatus(sessionId, "running")
  } else if (rt.status === "stopped") {
    log.info({ sessionId }, "resuming stopped session (start)")
    // Docker hands out fresh ephemeral host ports on start, so every cached
    // binding is stale here — and the port one of them names may already belong
    // to a different session's container.
    invalidatePorts(rt)
    await startSessionContainers(sessionId)
    rt.containers = await getSessionContainers(sessionId)

    // Only promote to "running" if Docker agrees. Per-container start failures
    // (commonly a host-port conflict) are logged and swallowed rather than
    // thrown, so without this the session would look healthy while its ports
    // resolved to whatever else now holds them.
    const dockerStatus = await getSessionDockerStatus(sessionId)
    if (dockerStatus !== "running") {
      log.error({ sessionId, dockerStatus }, "resume failed: containers did not start")
      return undefined
    }
    rt.exposedPorts = await discoverExposedPorts(rt.containers)
    rt.status = "running"
    await db
      .update(liveSession)
      .set({ status: "running", exposedPorts: rt.exposedPorts })
      .where(eq(liveSession.id, sessionId))
  }

  rt.refCount++
  rt.lastActiveAt = Date.now()
  if (wasResumed) {
    recordEvent({ type: "tutorial.resume", userId: rt.userId, sessionId, slug: rt.slug })
    emitSessionChange(rt.userId)
  }
  return rt
}

// Detach a terminal. On the last disconnect, stamp lastActiveAt so the idle
// sweep can measure suspension/stop timeouts from this moment.
export function releaseSession(sessionId: string): void {
  const rt = sessions.get(sessionId)
  if (!rt) return
  rt.refCount = Math.max(0, rt.refCount - 1)
  if (rt.refCount === 0) {
    rt.lastActiveAt = Date.now()
    persistActivity(sessionId, rt.lastActiveAt).catch(() => { /* best-effort */ })
  }
}

// Permanently remove a session: tear down containers + volumes, drop the row,
// close its tutorial-tracking history. The only path that deletes containers.
export async function deleteSession(sessionId: string): Promise<void> {
  const rt = sessions.get(sessionId)
  // Surface a transient "stopping" state so the sidebar reflects the teardown
  // (and disables navigation to the session) while containers are removed. The
  // row is deleted below once teardown finishes, dropping it from the list.
  if (rt) {
    rt.status = "stopping"
    await persistStatus(sessionId, "stopping")
    emitSessionChange(rt.userId)
  }
  killSessionTerminals(sessionId)
  await markTutorialEnded(sessionId).catch(() => { /* tracking best-effort */ })

  let composePath = rt?.composePath
  let slug = rt?.slug
  let userId = rt?.userId
  if (!composePath || !slug || !userId) {
    const [row] = await db.select().from(liveSession).where(eq(liveSession.id, sessionId))
    composePath = composePath ?? row?.composePath
    slug = slug ?? row?.slug
    userId = userId ?? row?.userId
  }
  if (composePath && slug) {
    await composeDown(sessionId, composePath, slug).catch((err) =>
      log.error({ err, sessionId }, "deleteSession composeDown failed"),
    )
  } else {
    // No metadata anywhere — fall back to label-based teardown.
    await removeDemoerProject(sessionId).catch(() => { /* best-effort */ })
  }

  sessions.delete(sessionId)
  await db.delete(liveSession).where(eq(liveSession.id, sessionId))
  recordEvent({ type: "tutorial.delete", userId, sessionId, slug })
  emitSessionChange(userId)
}

// Reset: destroy and recreate the containers (same compose project / sessionId),
// clearing volumes. The session row and identity are preserved.
export async function resetSession(sessionId: string): Promise<boolean> {
  const rt = sessions.get(sessionId)
  if (!rt) return false

  // The containers (and their exec'd shells) are about to be destroyed.
  killSessionTerminals(sessionId)
  await composeDown(sessionId, rt.composePath, rt.slug)
  await composeUp(sessionId, rt.composePath, rt.slug)

  rt.containers = await getSessionContainers(sessionId)
  rt.exposedPorts = await discoverExposedPorts(rt.containers)
  invalidatePorts(rt)
  rt.status = "running"
  rt.lastActiveAt = Date.now()

  await db
    .update(liveSession)
    .set({ status: "running", exposedPorts: rt.exposedPorts, lastActiveAt: new Date(rt.lastActiveAt) })
    .where(eq(liveSession.id, sessionId))
  recordEvent({ type: "tutorial.reset", userId: rt.userId, sessionId, slug: rt.slug })
  emitSessionChange(rt.userId)
  return true
}

// --- idle sweep (periodic, restart-safe) ---

// Note: terminals are deliberately NOT torn down here. `docker pause` freezes the
// exec'd processes and the held streams survive unpause, so a student who wanders
// off and comes back finds their shell and its running command exactly as they
// left them. Only stop/reset/delete destroy terminals.
async function suspend(sessionId: string, rt: Runtime): Promise<void> {
  log.info({ sessionId }, "idle sweep: suspending session (pause)")
  await pauseSessionContainers(sessionId)
  rt.status = "suspended"
  await persistStatus(sessionId, "suspended")
  recordEvent({ type: "tutorial.pause", userId: rt.userId, sessionId, slug: rt.slug, detail: "idle timeout" })
  emitSessionChange(rt.userId)
}

async function forceStop(sessionId: string, rt: Runtime): Promise<void> {
  log.info({ sessionId }, "idle sweep: stopping suspended session (docker stop)")
  // docker stop kills the exec'd processes; drop the now-dead streams.
  killSessionTerminals(sessionId)
  await stopSessionContainers(sessionId)
  // The host ports are released back to the pool the moment the containers stop,
  // so any cached binding now describes whatever claims them next.
  invalidatePorts(rt)
  rt.status = "stopped"
  await persistStatus(sessionId, "stopped")
  recordEvent({ type: "tutorial.stop", userId: rt.userId, sessionId, slug: rt.slug, detail: "idle timeout" })
  emitSessionChange(rt.userId)
}

// Pause idle running sessions; escalate long-idle suspended sessions to stopped
// (when the stop tier is enabled). Idle = no live terminal (refCount 0).
export async function idleSweep(): Promise<void> {
  const now = Date.now()
  for (const [id, rt] of sessions) {
    if (rt.refCount > 0) continue
    const idleFor = now - rt.lastActiveAt
    try {
      if (rt.status === "running" && idleFor > IDLE_MS) {
        await suspend(id, rt)
      } else if (rt.status === "suspended" && STOP_MS > 0 && idleFor > STOP_MS) {
        await forceStop(id, rt)
      }
    } catch (err) {
      log.error({ err, id }, "idle sweep transition failed")
    }
  }
}

// --- startup rehydration ---

function rowToRuntime(
  row: typeof liveSession.$inferSelect,
  containers: Map<string, string>,
  status: SessionStatusValue,
): Runtime {
  return {
    composePath: row.composePath,
    slug: row.slug,
    shells: new Map(Object.entries(row.shells)),
    users: new Map(Object.entries(row.users ?? {})),
    workdirs: new Map(Object.entries(row.workdirs ?? {})),
    primaryService: row.primaryService,
    serviceNames: row.serviceNames,
    containers,
    portCache: new Map(),
    protocolCache: new Map(),
    exposedPorts: row.exposedPorts,
    userId: row.userId,
    classId: row.classId ?? undefined,
    status,
    refCount: 0,
    lastActiveAt: row.lastActiveAt.getTime(),
  }
}

// Reconcile DB ↔ Docker on boot. Replaces the old cleanupOrphanedSessions
// (which deleted everything). Rebuilds in-memory runtimes for surviving
// sessions, drops rows whose containers are gone, and reaps Docker projects
// that have no DB row (true orphans / pre-feature leftovers).
export async function rehydrateSessions(): Promise<void> {
  const rows = await db.select().from(liveSession)
  const known = new Set<string>()

  for (const row of rows) {
    const containers = await getSessionContainers(row.id).catch(() => new Map<string, string>())
    if (containers.size === 0) {
      log.warn({ sessionId: row.id }, "rehydrate: containers gone, dropping stale row")
      await markTutorialEnded(row.id).catch(() => {})
      await db.delete(liveSession).where(eq(liveSession.id, row.id))
      continue
    }
    known.add(row.id)
    const dockerStatus = await getSessionDockerStatus(row.id)
    const status: SessionStatusValue = dockerStatus === "empty" ? "running" : dockerStatus
    sessions.set(row.id, rowToRuntime(row, containers, status))
    if (status !== row.status) await persistStatus(row.id, status)
    log.info({ sessionId: row.id, status }, "rehydrated session")
  }

  // Orphans: Docker has the project but we have no record of it.
  const dockerIds = await listDemoerSessionIds().catch(() => new Set<string>())
  for (const id of dockerIds) {
    if (known.has(id)) continue
    log.info({ sessionId: id }, "rehydrate: reaping orphan demoer project")
    await removeDemoerProject(id).catch(() => { /* best-effort */ })
  }
}

// --- bulk teardown ---

// Force-teardown every live session belonging to a class (used when a class ends).
export async function cleanupSessionsForClass(classId: string): Promise<void> {
  const rows = await db
    .select({ id: liveSession.id })
    .from(liveSession)
    .where(eq(liveSession.classId, classId))
  for (const { id } of rows) {
    await deleteSession(id).catch((err) => log.error({ err, id }, "class cleanup teardown failed"))
  }
}

// Teardown all of a user's live sessions (used when a student signs out — their
// anonymous account becomes unreachable, so the containers would otherwise leak).
export async function teardownSessionsForUser(userId: string): Promise<void> {
  const rows = await db
    .select({ id: liveSession.id })
    .from(liveSession)
    .where(eq(liveSession.userId, userId))
  for (const { id } of rows) {
    await deleteSession(id).catch((err) => log.error({ err, id }, "user teardown failed"))
  }
}

// --- read helpers ---

export interface MineSession {
  id: string
  slug: string
  status: SessionStatusValue
  exposedPorts: ExposedPort[]
}

// A user's live sessions for the sidebar. Runtime status (freshest) wins over
// the persisted row when a runtime exists.
export async function getSessionsForUser(userId: string): Promise<MineSession[]> {
  const rows = await db
    .select({
      id: liveSession.id,
      slug: liveSession.slug,
      status: liveSession.status,
      exposedPorts: liveSession.exposedPorts,
    })
    .from(liveSession)
    .where(eq(liveSession.userId, userId))
  return rows.map((r) => {
    const rt = sessions.get(r.id)
    return {
      id: r.id,
      slug: r.slug,
      status: rt?.status ?? r.status,
      exposedPorts: rt?.exposedPorts ?? r.exposedPorts,
    }
  })
}

export interface ResumableSession {
  id: string
  serviceNames: string[]
  primaryService: string
  exposedPorts: ExposedPort[]
  status: SessionStatusValue
}

// An existing live session for this user + tutorial, if any — used to dedupe
// launches so reopening a tutorial resumes its session instead of spawning a
// duplicate set of containers.
export async function findUserSessionForSlug(
  userId: string,
  slug: string,
): Promise<ResumableSession | undefined> {
  const [row] = await db
    .select()
    .from(liveSession)
    .where(and(eq(liveSession.userId, userId), eq(liveSession.slug, slug)))
    .limit(1)
  if (!row) return undefined
  const rt = sessions.get(row.id)
  return {
    id: row.id,
    serviceNames: row.serviceNames,
    primaryService: row.primaryService,
    exposedPorts: rt?.exposedPorts ?? row.exposedPorts,
    status: rt?.status ?? row.status,
  }
}

/**
 * How many live sessions are running this tutorial.
 *
 * Saving a compose file does not disturb them — their containers were created
 * from the previous definition and keep running until reset — so the editor
 * uses this to say how many learners are still on the old version.
 */
export function countLiveSessionsForSlug(slug: string): number {
  let n = 0
  for (const rt of sessions.values()) if (rt.slug === slug) n++
  return n
}

export function getSession(sessionId: string): PendingSession | undefined {
  return sessions.get(sessionId)
}

export function getSessionStatus(sessionId: string): SessionStatusValue | undefined {
  return sessions.get(sessionId)?.status
}

export function sessionShortId(sessionId: string): string {
  return sessionId.replace(/-/g, "").slice(0, 12)
}

// Best-effort slug lookup from the in-memory store.
export function getSessionSlug(sessionId: string): string | undefined {
  return sessions.get(sessionId)?.slug
}

// Whether a session currently has a live terminal connection.
export function isSessionActive(sessionId: string): boolean {
  return (sessions.get(sessionId)?.refCount ?? 0) > 0
}

// The auth user that owns a session.
export function getSessionOwner(sessionId: string): string | undefined {
  return sessions.get(sessionId)?.userId
}

// The owner of a persisted session, read from the DB. Works even when the
// session isn't in the in-memory map (e.g. after a failed rehydrate), so the
// status page can still authorize teardown of a stranded session.
export async function getPersistedSessionOwner(sessionId: string): Promise<string | undefined> {
  return (await getPersistedSessionOwnership(sessionId))?.userId
}

// Owner and owning class of a persisted session, for authorizing actions on a
// session that isn't in the in-memory map (e.g. after a failed rehydrate). The
// classId is what scopes a teacher's reach to their own classes.
export async function getPersistedSessionOwnership(
  sessionId: string,
): Promise<{ userId: string; classId: string | null } | undefined> {
  const [row] = await db
    .select({ userId: liveSession.userId, classId: liveSession.classId })
    .from(liveSession)
    .where(eq(liveSession.id, sessionId))
  return row
}

export function getSessionByShortId(
  shortId: string,
): { sessionId: string; session: PendingSession } | undefined {
  // Exact match, not a prefix. A prefix match is only safe while the caller
  // guarantees a full-length id (the proxy's host regex pins 12 hex chars), and
  // that is not a property this function should depend on.
  for (const [id, session] of sessions) {
    if (sessionShortId(id) === shortId) return { sessionId: id, session }
  }
  return undefined
}
