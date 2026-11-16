/** Shapes that cross the wire between the backend and the browser. This module must import nothing: neither package's node_modules is reachable from here. */

// `id` and `title` exist only for database-backed tutorials; pages read from disk are identified by ordinal.
export interface TutorialPage { page: number; content: string; id?: string; title?: string }
export interface TutorialMeta { slug: string; title: string; description: string; difficulty: string; tags: string[] }
export interface TutorialWithPages extends TutorialMeta { pages: TutorialPage[] }

export interface ExposedPort { service: string; port: number }
export interface ProxyConfig { hostEnabled: boolean; hostDomain: string; backendPort: number; shortSessionId: string }

// "stopping" is transient: containers are being torn down in the background and the row is deleted afterwards.
export type SessionStatusValue = "creating" | "running" | "suspended" | "stopped" | "stopping"
// `services` lists the services that have a terminal, in tab order; it is empty while the status is "creating".
export interface SessionResponse { sessionId: string; services: string[]; primary: string; exposedPorts: ExposedPort[]; proxyConfig: ProxyConfig; status: SessionStatusValue }
export interface MineSessionResponse { id: string; slug: string; status: SessionStatusValue; exposedPorts: ExposedPort[]; proxyConfig: ProxyConfig }

/** A WebSocket close code. Deliberately not 1011: 1011 tells the client to retry, and retrying cannot help here, so the client stops and shows the close reason. */
export const WS_CONTAINER_DEAD = 4004

// "suspended" is separate from "down" because demoer pauses idle sessions on purpose.
export type SessionHealth = "healthy" | "degraded" | "suspended" | "down" | "unknown"
// No container id on purpose: this is the learner-facing shape. `state` is Docker's state (running, exited, created, restarting, paused, dead); `status` is its human summary, e.g. "Exited (1) 2 minutes ago".
export interface SessionContainerInfo { service: string; state: string; status: string }
export interface SessionContainersResponse { health: SessionHealth; containers: SessionContainerInfo[] }

export interface ContainerStatus {
  id: string; name: string; service: string; image: string
  state: string; status: string; createdAt: number
  memUsage: number | null; memLimit: number | null; cpuPercent: number | null
}
export interface SessionStatus {
  sessionId: string; project: string; slug: string | null
  createdAt: number; running: boolean; active: boolean
  // suspended = all containers paused; stopped = has containers, none running/paused.
  suspended: boolean; stopped: boolean
  user: { id: string; name: string; role: string } | null
  className: string | null
  // 1-based tutorial page the reader is on (from live_session), or null if unknown.
  currentPage: number | null
  containers: ContainerStatus[]
}
export interface HostStatus {
  hostname: string; platform: string; arch: string
  cpuCount: number; loadAvg: [number, number, number]; uptime: number
  memTotal: number; memUsed: number; memFree: number
}
export interface DockerStatus {
  serverVersion: string; containersRunning: number; containersTotal: number
  images: number; memTotal: number
}
export interface StatusResponse {
  host: HostStatus; docker: DockerStatus
  sessions: SessionStatus[]; generatedAt: number
}

export type LintSeverity = "error" | "warning" | "info"
export interface LintFinding {
  id: string
  severity: LintSeverity
  /** JSON path into the compose document, e.g. "services.web.ports[0]". */
  path: string
  message: string
  /** Which section of docs/SECURE-TUTORIALS.md explains it. */
  doc?: string
}

export const ASSET_LIMITS = {
  maxBytes: 2 * 1024 * 1024,
  maxPerTutorial: 20,
  maxBytesPerTutorial: 20 * 1024 * 1024,
} as const
