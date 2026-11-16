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
import { db, schema } from "../db/index.js"
import { markTutorialEnded } from "../tracking.js"
import { recordEvent } from "../events.js"
import { sessionLog as log } from "../debug.js"
import type { PendingSession, ExposedPort, SessionStatusValue } from "../types.js"

export type { PendingSession, SessionStatusValue }

const { liveSession } = schema

// The live_session table is the source of truth; this Map is rebuilt from it on boot and adds what is re-derived from Docker.
interface Runtime extends PendingSession {
  status: SessionStatusValue
  refCount: number
  lastActiveAt: number
}

const sessions = new Map<string, Runtime>()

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

// IDLE: running → suspended (pause). STOP: suspended → stopped (docker stop); 0 or blank disables it.
const IDLE_MS = (Number(process.env.SESSION_IDLE_TIMEOUT_MINUTES) || 30) * 60_000
const STOP_MIN = Number(process.env.SESSION_STOP_TIMEOUT_MINUTES) || 0
const STOP_MS = STOP_MIN > 0 ? STOP_MIN * 60_000 : 0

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

// A no-op if the session row is gone (torn down mid-navigation).
export async function setSessionPage(id: string, page: number): Promise<void> {
  await db.update(liveSession).set({ currentPage: page }).where(eq(liveSession.id, id))
}

// A host binding is valid only while its container runs: Docker reassigns the port on stop/start, so a stale entry points the proxy at another tenant. Call this on every transition that can rebind ports.
function invalidatePorts(rt: PendingSession): void {
  rt.portCache.clear()
  rt.protocolCache.clear()
}

export async function discoverExposedPorts(containers: Map<string, string>): Promise<ExposedPort[]> {
  const exposedPorts: ExposedPort[] = []
  for (const [service, containerId] of containers) {
    const ports = await getContainerPublishedPorts(containerId)
    for (const port of ports) exposedPorts.push({ service, port })
  }
  return exposedPorts
}

// Registers the session before containers exist so the sidebar shows it while images pull. Call markSessionRunning once they are up.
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

// Resumes a suspended or stopped session first.
export async function acquireSession(sessionId: string): Promise<PendingSession | undefined> {
  const rt = sessions.get(sessionId)
  if (!rt) return undefined

  // The WS handler treats undefined as "not ready" and rejects.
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
    // Docker assigns fresh host ports on start, so every cached binding is stale here.
    invalidatePorts(rt)
    await startSessionContainers(sessionId)
    rt.containers = await getSessionContainers(sessionId)

    // Only promote to "running" if Docker agrees: per-container start failures (commonly a host-port conflict) are logged, not thrown.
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

// On the last disconnect, stamp lastActiveAt: the idle sweep measures its timeouts from it.
export function releaseSession(sessionId: string): void {
  const rt = sessions.get(sessionId)
  if (!rt) return
  rt.refCount = Math.max(0, rt.refCount - 1)
  if (rt.refCount === 0) {
    rt.lastActiveAt = Date.now()
    persistActivity(sessionId, rt.lastActiveAt).catch(() => { /* best-effort */ })
  }
}

// The only path that deletes containers.
export async function deleteSession(sessionId: string): Promise<void> {
  const rt = sessions.get(sessionId)
  // A transient "stopping" state so the sidebar disables navigation while containers are removed.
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

// Keeps the session row and id; clears volumes.
export async function resetSession(sessionId: string): Promise<boolean> {
  const rt = sessions.get(sessionId)
  if (!rt) return false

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

// Terminals are deliberately kept: `docker pause` freezes the exec'd processes and the streams survive unpause.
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
  // Stopped containers release their host ports, so cached bindings are stale.
  invalidatePorts(rt)
  rt.status = "stopped"
  await persistStatus(sessionId, "stopped")
  recordEvent({ type: "tutorial.stop", userId: rt.userId, sessionId, slug: rt.slug, detail: "idle timeout" })
  emitSessionChange(rt.userId)
}

// Idle means no live terminal (refCount 0).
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

// Rebuilds runtimes for surviving sessions, drops rows whose containers are gone, and reaps Docker projects with no row.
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

  const dockerIds = await listDemoerSessionIds().catch(() => new Set<string>())
  for (const id of dockerIds) {
    if (known.has(id)) continue
    log.info({ sessionId: id }, "rehydrate: reaping orphan demoer project")
    await removeDemoerProject(id).catch(() => { /* best-effort */ })
  }
}

export async function cleanupSessionsForClass(classId: string): Promise<void> {
  const rows = await db
    .select({ id: liveSession.id })
    .from(liveSession)
    .where(eq(liveSession.classId, classId))
  for (const { id } of rows) {
    await deleteSession(id).catch((err) => log.error({ err, id }, "class cleanup teardown failed"))
  }
}

// Used at student sign-out: the anonymous account becomes unreachable, so its containers would leak.
export async function teardownSessionsForUser(userId: string): Promise<void> {
  const rows = await db
    .select({ id: liveSession.id })
    .from(liveSession)
    .where(eq(liveSession.userId, userId))
  for (const { id } of rows) {
    await deleteSession(id).catch((err) => log.error({ err, id }, "user teardown failed"))
  }
}

export interface MineSession {
  id: string
  slug: string
  status: SessionStatusValue
  exposedPorts: ExposedPort[]
}

// Runtime status wins over the persisted row when a runtime exists.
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

// Used to dedupe launches: reopening a tutorial resumes its session.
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

/** Saving a compose file leaves these running on the old definition until reset; the editor shows the count. */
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

export function getSessionSlug(sessionId: string): string | undefined {
  return sessions.get(sessionId)?.slug
}

export function isSessionActive(sessionId: string): boolean {
  return (sessions.get(sessionId)?.refCount ?? 0) > 0
}

export function getSessionOwner(sessionId: string): string | undefined {
  return sessions.get(sessionId)?.userId
}

// Reads the DB, so it works when the session is missing from the in-memory map (after a failed rehydrate).
export async function getPersistedSessionOwner(sessionId: string): Promise<string | undefined> {
  return (await getPersistedSessionOwnership(sessionId))?.userId
}

// Works when the session is missing from the in-memory map. The classId scopes a teacher's reach to their own classes.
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
  // Exact match, not a prefix: a prefix is only safe if every caller passes a full-length id.
  for (const [id, session] of sessions) {
    if (sessionShortId(id) === shortId) return { sessionId: id, session }
  }
  return undefined
}
