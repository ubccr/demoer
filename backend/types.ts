import type { Duplex } from "node:stream"

// --- Tutorial types ---
// `id` and `title` are present only for database-backed tutorials; pages read
// from disk are identified by their filename ordinal alone.
export interface TutorialPage { page: number; content: string; id?: string; title?: string }
export interface TutorialMeta { slug: string; title: string; description: string; difficulty: string; tags: string[] }
export interface TutorialWithPages extends TutorialMeta { pages: TutorialPage[] }
export interface TutorialSessionInfo { composePath: string; primary: string; serviceNames: string[]; shells: Map<string, string>; users: Map<string, string>; workdirs: Map<string, string> }

// --- Session types ---
export interface ExposedPort { service: string; port: number }
export interface ProxyConfig { hostEnabled: boolean; hostDomain: string; backendPort: number; shortSessionId: string }
export interface PendingSession {
  composePath: string; slug: string; shells: Map<string, string>; users: Map<string, string>; workdirs: Map<string, string>
  primaryService: string; serviceNames: string[]
  containers: Map<string, string>
  // Both caches are keyed "service:containerPort" and describe a *running*
  // container's host binding. A host port only identifies a container while that
  // container is up — Docker reassigns ephemeral ports across a stop/start, and
  // another session's container can take the vacated one. So both must be dropped
  // by invalidatePorts() on every transition that can rebind ports.
  portCache: Map<string, number>
  protocolCache: Map<string, "http" | "https">
  exposedPorts: ExposedPort[]
  // Auth/class ownership (set when a class student launches a tutorial).
  userId?: string; classId?: string
}

// --- API response types ---
// "stopping" is a transient state while a session's containers are being torn
// down in the background (after a user stops a tutorial); the row is deleted
// once teardown completes.
export type SessionStatusValue = "creating" | "running" | "suspended" | "stopped" | "stopping"
export interface SessionResponse { sessionId: string; services: string[]; primary: string; exposedPorts: ExposedPort[]; proxyConfig: ProxyConfig; status: SessionStatusValue }
export interface SessionInfoResponse { services: string[]; primary: string; exposedPorts: ExposedPort[]; proxyConfig: ProxyConfig; status: SessionStatusValue }
export interface MineSessionResponse { id: string; slug: string; status: SessionStatusValue; exposedPorts: ExposedPort[]; proxyConfig: ProxyConfig }

/**
 * WebSocket close code for "the container behind this terminal is not running".
 *
 * In the application range (4000-4999) and deliberately distinct from 1011: 1011
 * means a transient failure the client should retry, and this is the opposite —
 * retrying cannot help until somebody fixes the compose file. The close reason
 * carries the text shown in the terminal.
 *
 * Mirrored in frontend/src/types.ts, which is how every other API shape in this
 * codebase crosses the boundary.
 */
export const WS_CONTAINER_DEAD = 4004

// The aggregate a learner sees next to their terminal. "suspended" is separate
// from "down" because demoer pauses a session's containers on purpose when it
// idles out — reporting an intended pause in red would train people to ignore
// the indicator.
export type SessionHealth = "healthy" | "degraded" | "suspended" | "down" | "unknown"
// No container id: this is the learner-facing shape, and an id is only useful to
// somebody who can already reach the Docker socket.
export interface SessionContainerInfo { service: string; state: string; status: string }
export interface SessionContainersResponse { health: SessionHealth; containers: SessionContainerInfo[] }

// --- Docker types ---
export interface ExecHandle { execId: string; socket: Duplex }

// --- Status types ---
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

// --- Proxy types ---
export interface ResolvedTarget {
  host: string; port: number; path: string; protocol: "http" | "https"
  // False when `protocol` is just the default guess rather than a value proven by
  // an earlier request. Only an unproven target may be flipped on an ambiguous
  // connection reset, so a transient reset can't retarget a known-good service.
  protocolKnown: boolean
  // Write the working protocol back to the owning session's cache, so later
  // requests to this service:port start with the right one. Session-scoped on
  // purpose: "this host port speaks https" is only true while the container
  // holding that port is alive, and ports are recycled between containers.
  rememberProtocol: (protocol: "http" | "https") => void
}
