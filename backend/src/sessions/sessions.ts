import { and, eq } from "drizzle-orm"
import {
  composeUp,
  composeDown,
  composePause,
  composeUnpause,
  composeStart,
  composeStop,
  listSessionContainers,
  listDemoerSessionIds,
  projectState,
  type SessionContainer,
} from "./docker.js"
import { publishLaunch, parseComposeLine } from "./launch-progress.js"
import { killSessionTerminals } from "./terminals.js"
import { db, schema } from "../db/index.js"
import { markTutorialEnded, recordTutorialStart } from "../tracking.js"
import { recordEvent } from "../events.js"
import { sessionLog as log } from "../debug.js"
import { createTopic } from "../topic.js"
import { getLaunchSpec, type LaunchSpec } from "../tutorials/tutorials.js"
import type { Session, ExposedPort, SessionStatusValue, TerminalTarget } from "../types.js"

const { liveSession } = schema

// The live_session table says which sessions exist; this Map is rebuilt from it on boot and adds what is read from Docker.
interface Runtime extends Session {
  refCount: number
  lastActiveAt: number
}

const sessions = new Map<string, Runtime>()

/** Emits the id of the user whose session list changed. */
export const sessionEvents = createTopic<string>("sessions")

// IDLE: running → suspended (pause). STOP: suspended → stopped (docker stop); 0 or blank disables it.
const IDLE_MS = (Number(process.env.SESSION_IDLE_TIMEOUT_MINUTES) || 30) * 60_000
const STOP_MS = (Number(process.env.SESSION_STOP_TIMEOUT_MINUTES) || 0) * 60_000

async function setStatus(id: string, rt: Runtime, status: SessionStatusValue): Promise<void> {
  rt.status = status
  await db
    .update(liveSession)
    .set({ status })
    .where(eq(liveSession.id, id))
    .catch((err) => log.error({ err, id, status }, "persisting session status failed"))
  sessionEvents.emit(rt.userId)
}

// A no-op if the session row is gone (torn down mid-navigation).
export async function setSessionPage(id: string, page: number): Promise<void> {
  await db.update(liveSession).set({ currentPage: page }).where(eq(liveSession.id, id))
}

/** Thrown when the containers came up but none accepts a terminal. */
export class NoTerminalError extends Error {}

// Replaces everything read from Docker. A host port is valid only while its container runs, so the caches go too: a stale entry would point the proxy at another tenant.
function applyContainers(rt: Runtime, containers: SessionContainer[], order: string[], primary: string): void {
  const rank = (service: string) => {
    const i = order.indexOf(service)
    return i < 0 ? order.length : i
  }
  const sorted = [...containers].sort((a, b) => rank(a.service) - rank(b.service))

  const terminals = new Map<string, TerminalTarget>()
  const exposedPorts: ExposedPort[] = []
  for (const c of sorted) {
    for (const port of c.publishedPorts) exposedPorts.push({ service: c.service, port })
    if ((c.labels["demoer.exec"] ?? "").toLowerCase() === "false") continue
    terminals.set(c.service, {
      containerId: c.id,
      shell: c.labels["demoer.shell"] || "/bin/sh",
      user: c.labels["demoer.user"] ?? "",
      workdir: c.labels["demoer.workdir"] ?? "",
    })
  }
  const [firstAttachable] = terminals.keys()
  if (!firstAttachable) throw new NoTerminalError("every service sets demoer.exec=false")

  rt.terminals = terminals
  rt.containers = new Map(sorted.map((c) => [c.service, c.id]))
  rt.exposedPorts = exposedPorts
  rt.primaryService = terminals.has(primary) ? primary : firstAttachable
  rt.portCache.clear()
  rt.protocolCache.clear()
}

async function persistRunning(id: string, rt: Runtime): Promise<void> {
  rt.status = "running"
  rt.lastActiveAt = Date.now()
  await db
    .update(liveSession)
    .set({
      status: "running",
      primaryService: rt.primaryService,
      serviceNames: [...rt.terminals.keys()],
      exposedPorts: rt.exposedPorts,
      lastActiveAt: new Date(rt.lastActiveAt),
    })
    .where(eq(liveSession.id, id))
  sessionEvents.emit(rt.userId)
}

async function bringUp(id: string, rt: Runtime, spec: LaunchSpec, onLine?: (line: string) => void): Promise<void> {
  await composeUp(id, { dir: spec.dir, text: spec.composeText }, rt.slug, onLine)
  applyContainers(rt, await listSessionContainers(id), spec.serviceOrder, spec.primary)
  await persistRunning(id, rt)
}

/** Registers the session as "creating" and returns its id at once; the containers start in the background and progress is published on the session's launch channel. */
export async function launchSession(opts: {
  userId: string
  slug: string
  classId?: string
  spec: LaunchSpec
}): Promise<string> {
  const { userId, slug, classId, spec } = opts
  const id = crypto.randomUUID()
  const rt: Runtime = {
    slug,
    userId,
    classId,
    status: "creating",
    primaryService: spec.primary,
    terminals: new Map(),
    containers: new Map(),
    portCache: new Map(),
    protocolCache: new Map(),
    exposedPorts: [],
    refCount: 0,
    lastActiveAt: Date.now(),
  }
  sessions.set(id, rt)
  await db.insert(liveSession).values({
    id,
    userId,
    classId: classId ?? null,
    slug,
    primaryService: spec.primary,
    serviceNames: [],
    exposedPorts: [],
    status: "creating",
  })
  recordEvent({ type: "tutorial.start", userId, sessionId: id, slug })
  sessionEvents.emit(userId)

  void (async () => {
    publishLaunch(id, { kind: "progress", phase: "pulling", message: "Preparing session…" })
    try {
      await bringUp(id, rt, spec, (line) => {
        publishLaunch(id, { kind: "output", line })
        const milestone = parseComposeLine(line)
        if (milestone) publishLaunch(id, milestone)
      })
      // Deleted while the images were pulling: the catch below removes the containers that have just started.
      if (sessions.get(id) !== rt) throw new Error("session was deleted during launch")
      if (classId) await recordTutorialStart({ classId, userId, slug, liveSessionId: id })
      recordEvent({ type: "tutorial.ready", userId, sessionId: id, slug })
      log.info({ sessionId: id, services: rt.terminals.size, exposedPorts: rt.exposedPorts.length }, "session ready")
      publishLaunch(id, { kind: "progress", phase: "ready", message: "Session ready" })
    } catch (err) {
      log.error({ err, sessionId: id, slug }, "session launch failed")
      const message =
        err instanceof NoTerminalError ? "This tutorial has no service with a terminal" : "Failed to start session"
      publishLaunch(id, { kind: "progress", phase: "error", message })
      // Remove the half-created session so it does not linger in the sidebar.
      await deleteSession(id).catch(() => { /* best-effort */ })
    }
  })()

  return id
}

/** Takes a reference for a terminal connection, resuming a suspended or stopped session first. Returns undefined when the session is not usable. */
export async function acquireSession(sessionId: string): Promise<Session | undefined> {
  const rt = sessions.get(sessionId)
  if (!rt || rt.status === "creating" || rt.status === "stopping") return undefined

  if (rt.status !== "running") {
    log.info({ sessionId, from: rt.status }, "resuming session")
    try {
      if (rt.status === "suspended") {
        await composeUnpause(sessionId)
      } else {
        await composeStart(sessionId)
      }
      const containers = await listSessionContainers(sessionId)
      // A start that fails on one container (commonly a host-port conflict) must not be reported as running.
      if (projectState(containers) !== "running") throw new Error("containers did not start")
      // A stop/start gives every container fresh host ports; unpause does not, but re-reading is harmless.
      applyContainers(rt, containers, [...rt.terminals.keys()], rt.primaryService)
    } catch (err) {
      log.error({ err, sessionId }, "resume failed")
      return undefined
    }
    await persistRunning(sessionId, rt)
    recordEvent({ type: "tutorial.resume", userId: rt.userId, sessionId, slug: rt.slug })
  }

  rt.refCount++
  rt.lastActiveAt = Date.now()
  return rt
}

// On the last disconnect, stamp lastActiveAt: the idle sweep measures its timeouts from it.
export function releaseSession(sessionId: string): void {
  const rt = sessions.get(sessionId)
  if (!rt) return
  rt.refCount = Math.max(0, rt.refCount - 1)
  if (rt.refCount === 0) {
    rt.lastActiveAt = Date.now()
    db.update(liveSession)
      .set({ lastActiveAt: new Date(rt.lastActiveAt) })
      .where(eq(liveSession.id, sessionId))
      .catch(() => { /* best-effort */ })
  }
}

/** Also works for a session that is missing from the in-memory map. */
export async function deleteSession(sessionId: string): Promise<void> {
  const rt = sessions.get(sessionId)
  // A transient "stopping" state so the sidebar disables navigation while containers are removed.
  if (rt) await setStatus(sessionId, rt, "stopping")
  killSessionTerminals(sessionId)
  await markTutorialEnded(sessionId).catch(() => { /* tracking best-effort */ })
  await composeDown(sessionId).catch(() => { /* logged by composeDown; the row is removed regardless */ })

  sessions.delete(sessionId)
  const [row] = await db
    .delete(liveSession)
    .where(eq(liveSession.id, sessionId))
    .returning({ userId: liveSession.userId, slug: liveSession.slug })
  if (row) {
    recordEvent({ type: "tutorial.delete", userId: row.userId, sessionId, slug: row.slug })
    sessionEvents.emit(row.userId)
  }
}

/** Recreates the containers and volumes from the tutorial's current definition, keeping the session id. */
export async function resetSession(sessionId: string): Promise<boolean> {
  const rt = sessions.get(sessionId)
  if (!rt) return false
  const spec = getLaunchSpec(rt.slug)
  if (!spec) throw new Error(`tutorial ${rt.slug} is no longer launchable`)

  killSessionTerminals(sessionId)
  await composeDown(sessionId)
  await bringUp(sessionId, rt, spec)
  recordEvent({ type: "tutorial.reset", userId: rt.userId, sessionId, slug: rt.slug })
  return true
}

// Idle means no live terminal (refCount 0).
export async function idleSweep(): Promise<void> {
  const now = Date.now()
  for (const [id, rt] of sessions) {
    if (rt.refCount > 0) continue
    const idleFor = now - rt.lastActiveAt
    try {
      if (rt.status === "running" && idleFor > IDLE_MS) {
        // Terminals are kept: `docker pause` freezes the exec'd processes and their streams survive unpause.
        await composePause(id)
        await setStatus(id, rt, "suspended")
        recordEvent({ type: "tutorial.pause", userId: rt.userId, sessionId: id, slug: rt.slug, detail: "idle timeout" })
      } else if (rt.status === "suspended" && STOP_MS > 0 && idleFor > STOP_MS) {
        // Stopping kills the exec'd processes, so their streams are dead.
        killSessionTerminals(id)
        await composeStop(id)
        rt.portCache.clear()
        rt.protocolCache.clear()
        await setStatus(id, rt, "stopped")
        recordEvent({ type: "tutorial.stop", userId: rt.userId, sessionId: id, slug: rt.slug, detail: "idle timeout" })
      }
    } catch (err) {
      log.error({ err, id }, "idle sweep transition failed")
    }
  }
}

/** Rebuilds runtimes for surviving sessions, drops rows whose containers are gone, and removes Docker projects with no row. */
export async function rehydrateSessions(): Promise<void> {
  const rows = await db.select().from(liveSession)
  const known = new Set<string>()

  for (const row of rows) {
    const containers = await listSessionContainers(row.id).catch(() => [])
    const rt: Runtime = {
      slug: row.slug,
      userId: row.userId,
      classId: row.classId ?? undefined,
      status: "running",
      primaryService: row.primaryService,
      terminals: new Map(),
      containers: new Map(),
      portCache: new Map(),
      protocolCache: new Map(),
      exposedPorts: [],
      refCount: 0,
      lastActiveAt: row.lastActiveAt.getTime(),
    }
    const state = projectState(containers)
    try {
      if (state === "empty") throw new Error("containers are gone")
      applyContainers(rt, containers, row.serviceNames, row.primaryService)
    } catch (err) {
      log.warn({ sessionId: row.id, err }, "rehydrate: dropping unusable session")
      await markTutorialEnded(row.id).catch(() => {})
      await db.delete(liveSession).where(eq(liveSession.id, row.id))
      continue
    }
    known.add(row.id)
    sessions.set(row.id, rt)
    // Docker is the truth for the state: the row may predate a host reboot.
    await setStatus(row.id, rt, state)
    log.info({ sessionId: row.id, status: rt.status }, "rehydrated session")
  }

  const dockerIds = await listDemoerSessionIds().catch(() => new Set<string>())
  for (const id of dockerIds) {
    if (known.has(id)) continue
    log.info({ sessionId: id }, "rehydrate: removing orphan demoer project")
    await composeDown(id).catch(() => { /* best-effort */ })
  }
}

async function deleteSessionsWhere(where: ReturnType<typeof eq>, what: string): Promise<void> {
  const rows = await db.select({ id: liveSession.id }).from(liveSession).where(where)
  for (const { id } of rows) {
    await deleteSession(id).catch((err) => log.error({ err, id }, `${what} teardown failed`))
  }
}

export const cleanupSessionsForClass = (classId: string) =>
  deleteSessionsWhere(eq(liveSession.classId, classId), "class")

/** Used at student sign-out: the anonymous account becomes unreachable, so its containers would leak. */
export const teardownSessionsForUser = (userId: string) =>
  deleteSessionsWhere(eq(liveSession.userId, userId), "user")

export interface SessionSummary {
  id: string
  slug: string
  status: SessionStatusValue
  primaryService: string
  serviceNames: string[]
  exposedPorts: ExposedPort[]
}

type SessionRow = typeof liveSession.$inferSelect

// The runtime wins over the row when it exists: the row lags a transition by one write.
function summarise(row: SessionRow): SessionSummary {
  const rt = sessions.get(row.id)
  return {
    id: row.id,
    slug: row.slug,
    status: rt?.status ?? row.status,
    primaryService: rt?.primaryService ?? row.primaryService,
    serviceNames: rt ? [...rt.terminals.keys()] : row.serviceNames,
    exposedPorts: rt?.exposedPorts ?? row.exposedPorts,
  }
}

export async function getSessionsForUser(userId: string): Promise<SessionSummary[]> {
  const rows = await db.select().from(liveSession).where(eq(liveSession.userId, userId))
  return rows.map(summarise)
}

/** Launches are deduplicated on this: reopening a tutorial resumes its session. */
export async function findUserSessionForSlug(userId: string, slug: string): Promise<SessionSummary | undefined> {
  const [row] = await db
    .select()
    .from(liveSession)
    .where(and(eq(liveSession.userId, userId), eq(liveSession.slug, slug)))
    .limit(1)
  return row && summarise(row)
}

export async function getSessionSummary(sessionId: string): Promise<SessionSummary | undefined> {
  const [row] = await db.select().from(liveSession).where(eq(liveSession.id, sessionId))
  return row && summarise(row)
}

/** Saving a compose file leaves these running on the old definition until reset; the editor shows the count. */
export function countLiveSessionsForSlug(slug: string): number {
  let n = 0
  for (const rt of sessions.values()) if (rt.slug === slug) n++
  return n
}

export function getSession(sessionId: string): Session | undefined {
  return sessions.get(sessionId)
}

/** True while a terminal is connected. */
export function isSessionActive(sessionId: string): boolean {
  return (sessions.get(sessionId)?.refCount ?? 0) > 0
}

export function sessionShortId(sessionId: string): string {
  return sessionId.replace(/-/g, "").slice(0, 12)
}

// Reads the row, so it works when the session is missing from the in-memory map. The classId scopes a teacher's reach to their own classes.
export async function getPersistedSessionOwnership(
  sessionId: string,
): Promise<{ userId: string; classId: string | null } | undefined> {
  const [row] = await db
    .select({ userId: liveSession.userId, classId: liveSession.classId })
    .from(liveSession)
    .where(eq(liveSession.id, sessionId))
  return row
}

export function getSessionByShortId(shortId: string): { sessionId: string; session: Session } | undefined {
  // Exact match, not a prefix: a prefix is only safe if every caller passes a full-length id.
  for (const [id, session] of sessions) {
    if (sessionShortId(id) === shortId) return { sessionId: id, session }
  }
  return undefined
}
