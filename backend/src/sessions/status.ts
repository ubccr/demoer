import os from "node:os"
import { inArray, eq } from "drizzle-orm"
import { docker, projectState, sessionIdFromProject } from "./docker.js"
import { db, schema } from "../db/index.js"
import { isSessionActive } from "./sessions.js"
import { dockerLog as log } from "../debug.js"
import type {
  ContainerStatus,
  SessionStatus,
  HostStatus,
  DockerStatus,
  StatusResponse,
} from "../types.js"

const PROJECT_LABEL = "com.docker.compose.project"
const SERVICE_LABEL = "com.docker.compose.service"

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

// Returns null when the sample lacks deltas, as on the first read of a new container.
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
    // dockerode's stats({ stream: false }) resolves to a single stats object, but its types model only the streaming overload — narrow at this boundary.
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

// live_session has the owner, class and page of every session. A project with no row is left with nulls.
async function enrichFromRows(sessions: SessionStatus[]): Promise<void> {
  if (sessions.length === 0) return
  const { liveSession, user, classroom } = schema
  const rows = await db
    .select({
      id: liveSession.id,
      slug: liveSession.slug,
      currentPage: liveSession.currentPage,
      userId: user.id,
      userName: user.name,
      userRole: user.role,
      className: classroom.name,
    })
    .from(liveSession)
    .innerJoin(user, eq(user.id, liveSession.userId))
    .leftJoin(classroom, eq(classroom.id, liveSession.classId))
    .where(inArray(liveSession.id, sessions.map((s) => s.sessionId)))
  const byId = new Map(rows.map((r) => [r.id, r]))

  for (const s of sessions) {
    const row = byId.get(s.sessionId)
    if (!row) continue
    s.slug = row.slug
    s.currentPage = row.currentPage
    s.user = { id: row.userId, name: row.userName, role: row.userRole }
    s.className = row.className
  }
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

  const demoer = containers.filter((c) =>
    sessionIdFromProject(c.Labels?.[PROJECT_LABEL]) !== null,
  )

  const liveStats = new Map<string, Awaited<ReturnType<typeof getContainerLiveStats>>>()
  await Promise.all(
    demoer
      .filter((c) => c.State === "running" && c.Id)
      .map(async (c) => liveStats.set(c.Id!, await getContainerLiveStats(c.Id!))),
  )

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
    const state = projectState(list)
    const createdAt = list.reduce(
      (min, c) => (c.createdAt && (min === 0 || c.createdAt < min) ? c.createdAt : min),
      0,
    )
    sessions.push({
      sessionId,
      project,
      slug: null,
      createdAt,
      running: state === "running",
      active: isSessionActive(sessionId),
      suspended: state === "suspended",
      stopped: state === "stopped",
      user: null,
      className: null,
      currentPage: null,
      containers: list.sort((a, b) => a.service.localeCompare(b.service)),
    })
  }

  await enrichFromRows(sessions)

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
