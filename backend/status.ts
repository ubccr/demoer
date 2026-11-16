import os from "node:os"
import { inArray, eq } from "drizzle-orm"
import { docker, sessionIdFromProject } from "./docker.js"
import { db, schema } from "./db/index.js"
import { getSessionSlug, isSessionActive, getSessionOwner } from "./sessions.js"
import { dockerLog as log } from "./debug.js"
import type {
  ContainerStatus,
  SessionStatus,
  HostStatus,
  DockerStatus,
  StatusResponse,
} from "./types.js"

const PROJECT_LABEL = "com.docker.compose.project"
const SERVICE_LABEL = "com.docker.compose.service"

// The subset of Docker's container stats payload we read.
interface DockerStats {
  cpu_stats?: {
    cpu_usage?: { total_usage?: number; percpu_usage?: number[] }
    system_cpu_usage?: number
    online_cpus?: number
  }
  precpu_stats?: {
    cpu_usage?: { total_usage?: number }
    system_cpu_usage?: number
  }
  memory_stats?: {
    usage?: number
    limit?: number
    stats?: { cache?: number; inactive_file?: number }
  }
}

function getHostStatus(): HostStatus {
  const memTotal = os.totalmem()
  const memFree = os.freemem()
  const [l1 = 0, l5 = 0, l15 = 0] = os.loadavg()
  return {
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    cpuCount: os.cpus().length,
    loadAvg: [l1, l5, l15],
    uptime: os.uptime(),
    memTotal,
    memFree,
    memUsed: memTotal - memFree,
  }
}

// Standard Docker CPU% formula. Returns null if the sample lacks the deltas
// needed (e.g. first read of a just-started container).
function calcCpuPercent(stats: DockerStats): number | null {
  const cpuDelta =
    (stats.cpu_stats?.cpu_usage?.total_usage ?? NaN) - (stats.precpu_stats?.cpu_usage?.total_usage ?? NaN)
  const systemDelta =
    (stats.cpu_stats?.system_cpu_usage ?? NaN) - (stats.precpu_stats?.system_cpu_usage ?? NaN)
  const numCpus =
    stats.cpu_stats?.online_cpus ||
    stats.cpu_stats?.cpu_usage?.percpu_usage?.length ||
    0
  if (!Number.isFinite(cpuDelta) || !Number.isFinite(systemDelta)) return null
  if (systemDelta <= 0 || cpuDelta < 0 || numCpus <= 0) return null
  return (cpuDelta / systemDelta) * numCpus * 100
}

// Memory usage excluding page cache (matches `docker stats` reporting).
function calcMemUsage(stats: DockerStats): number | null {
  const usage = stats.memory_stats?.usage
  if (usage === undefined || !Number.isFinite(usage)) return null
  const cache = stats.memory_stats?.stats?.cache ?? stats.memory_stats?.stats?.inactive_file ?? 0
  return Math.max(0, usage - cache)
}

async function getContainerLiveStats(
  id: string,
): Promise<{ memUsage: number | null; memLimit: number | null; cpuPercent: number | null }> {
  try {
    // dockerode's stats({ stream: false }) resolves to a single stats object,
    // but its types model only the streaming overload — narrow at this boundary.
    const stats = (await docker.getContainer(id).stats({ stream: false })) as unknown as DockerStats
    const memLimit = stats.memory_stats?.limit
    return {
      memUsage: calcMemUsage(stats),
      memLimit: memLimit !== undefined && Number.isFinite(memLimit) ? memLimit : null,
      cpuPercent: calcCpuPercent(stats),
    }
  } catch (err) {
    log.debug({ err, id: id.slice(0, 12) }, "stats fetch failed")
    return { memUsage: null, memLimit: null, cpuPercent: null }
  }
}

// Attach the owning user + class to each session. Prefers persisted
// tutorial_session history (survives restarts) and falls back to the live
// in-memory store for sessions launched by registered users (no class record).
async function enrichSessionUsers(sessions: SessionStatus[]): Promise<void> {
  const ids = sessions.map((s) => s.sessionId)
  if (ids.length === 0) return

  const tsRows = await db
    .select({
      liveSessionId: schema.tutorialSession.liveSessionId,
      userId: schema.tutorialSession.userId,
      className: schema.classroom.name,
    })
    .from(schema.tutorialSession)
    .leftJoin(schema.classroom, eq(schema.tutorialSession.classId, schema.classroom.id))
    .where(inArray(schema.tutorialSession.liveSessionId, ids))

  const tsMap = new Map<string, { userId: string; className: string | null }>()
  for (const r of tsRows) {
    if (r.liveSessionId) tsMap.set(r.liveSessionId, { userId: r.userId, className: r.className })
  }

  const ownerBySession = new Map<string, string>()
  const userIds = new Set<string>()
  for (const s of sessions) {
    const fromHistory = tsMap.get(s.sessionId)
    s.className = fromHistory?.className ?? null
    const uid = fromHistory?.userId ?? getSessionOwner(s.sessionId)
    if (uid) {
      ownerBySession.set(s.sessionId, uid)
      userIds.add(uid)
    }
  }
  if (userIds.size === 0) return

  const userRows = await db
    .select({ id: schema.user.id, name: schema.user.name, role: schema.user.role })
    .from(schema.user)
    .where(inArray(schema.user.id, [...userIds]))
  const userMap = new Map(userRows.map((u) => [u.id, u]))

  for (const s of sessions) {
    const uid = ownerBySession.get(s.sessionId)
    s.user = uid ? userMap.get(uid) ?? null : null
  }
}

// Attach each session's current tutorial page from the durable live_session row.
async function enrichSessionPages(sessions: SessionStatus[]): Promise<void> {
  const ids = sessions.map((s) => s.sessionId)
  if (ids.length === 0) return

  const rows = await db
    .select({ id: schema.liveSession.id, currentPage: schema.liveSession.currentPage })
    .from(schema.liveSession)
    .where(inArray(schema.liveSession.id, ids))

  const pageById = new Map(rows.map((r) => [r.id, r.currentPage]))
  for (const s of sessions) s.currentPage = pageById.get(s.sessionId) ?? null
}

export async function getStatus(): Promise<StatusResponse> {
  const [containers, info] = await Promise.all([
    docker.listContainers({
      all: true,
      filters: { label: [PROJECT_LABEL] },
    }),
    docker.info().catch((err) => {
      log.debug({ err }, "docker.info failed")
      return null
    }),
  ])

  // Keep only demoer-managed compose projects.
  const demoer = containers.filter((c) =>
    sessionIdFromProject(c.Labels?.[PROJECT_LABEL]) !== null,
  )

  // Fetch live resource stats for running containers in parallel.
  const liveStats = new Map<string, Awaited<ReturnType<typeof getContainerLiveStats>>>()
  await Promise.all(
    demoer
      .filter((c) => c.State === "running" && c.Id)
      .map(async (c) => liveStats.set(c.Id!, await getContainerLiveStats(c.Id!))),
  )

  // Group containers into sessions (one compose project == one session/user).
  const byProject = new Map<string, ContainerStatus[]>()
  for (const c of demoer) {
    const project = c.Labels?.[PROJECT_LABEL]
    if (!project) continue
    const stats = (c.Id && liveStats.get(c.Id)) || {
      memUsage: null,
      memLimit: null,
      cpuPercent: null,
    }
    const entry: ContainerStatus = {
      id: c.Id?.slice(0, 12) ?? "",
      name: c.Names?.[0]?.replace(/^\//, "") ?? "",
      service: c.Labels?.[SERVICE_LABEL] ?? "",
      image: c.Image ?? "",
      state: c.State ?? "",
      status: c.Status ?? "",
      createdAt: c.Created ?? 0,
      ...stats,
    }
    const list = byProject.get(project)
    if (list) list.push(entry)
    else byProject.set(project, [entry])
  }

  const sessions: SessionStatus[] = []
  for (const [project, list] of byProject) {
    const sessionId = sessionIdFromProject(project) ?? project
    const running = list.some((c) => c.state === "running")
    const paused = list.some((c) => c.state === "paused")
    const suspended = !running && paused
    const stopped = list.length > 0 && !running && !paused
    const createdAt = list.reduce(
      (min, c) => (c.createdAt && (min === 0 || c.createdAt < min) ? c.createdAt : min),
      0,
    )
    sessions.push({
      sessionId,
      project,
      slug: getSessionSlug(sessionId) ?? null,
      createdAt,
      running,
      active: isSessionActive(sessionId),
      suspended,
      stopped,
      user: null,
      className: null,
      currentPage: null,
      containers: list.sort((a, b) => a.service.localeCompare(b.service)),
    })
  }

  await enrichSessionUsers(sessions)
  await enrichSessionPages(sessions)

  // Newest sessions first.
  sessions.sort((a, b) => b.createdAt - a.createdAt)

  const dockerStatus: DockerStatus = {
    serverVersion: info?.ServerVersion ?? "unknown",
    containersRunning: info?.ContainersRunning ?? demoer.filter((c) => c.State === "running").length,
    containersTotal: info?.Containers ?? demoer.length,
    images: info?.Images ?? 0,
    memTotal: info?.MemTotal ?? os.totalmem(),
  }

  return {
    host: getHostStatus(),
    docker: dockerStatus,
    sessions,
    generatedAt: Date.now(),
  }
}
