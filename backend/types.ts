import type { Duplex } from "node:stream"

// `id` and `title` exist only for database-backed tutorials; pages read from disk are identified by ordinal.
export interface TutorialPage { page: number; content: string; id?: string; title?: string }
export interface TutorialMeta { slug: string; title: string; description: string; difficulty: string; tags: string[] }
export interface TutorialWithPages extends TutorialMeta { pages: TutorialPage[] }
export interface TutorialSessionInfo { composePath: string; primary: string; serviceNames: string[]; shells: Map<string, string>; users: Map<string, string>; workdirs: Map<string, string> }

export interface ExposedPort { service: string; port: number }
export interface ProxyConfig { hostEnabled: boolean; hostDomain: string; backendPort: number; shortSessionId: string }
export interface PendingSession {
  composePath: string; slug: string; shells: Map<string, string>; users: Map<string, string>; workdirs: Map<string, string>
  primaryService: string; serviceNames: string[]
  containers: Map<string, string>
  // Keyed "service:containerPort". Docker reassigns host ports across a stop/start, so invalidatePorts() must drop both on every transition that can rebind ports.
  portCache: Map<string, number>
  protocolCache: Map<string, "http" | "https">
  exposedPorts: ExposedPort[]
  // Auth/class ownership (set when a class student launches a tutorial).
  userId?: string; classId?: string
}

// "stopping" is transient: containers are being torn down in the background and the row is deleted afterwards.
export type SessionStatusValue = "creating" | "running" | "suspended" | "stopped" | "stopping"
export interface SessionResponse { sessionId: string; services: string[]; primary: string; exposedPorts: ExposedPort[]; proxyConfig: ProxyConfig; status: SessionStatusValue }
export interface SessionInfoResponse { services: string[]; primary: string; exposedPorts: ExposedPort[]; proxyConfig: ProxyConfig; status: SessionStatusValue }
export interface MineSessionResponse { id: string; slug: string; status: SessionStatusValue; exposedPorts: ExposedPort[]; proxyConfig: ProxyConfig }

/** Deliberately not 1011: 1011 tells the client to retry, and retrying cannot help here. Mirrored in frontend/src/types.ts. */
export const WS_CONTAINER_DEAD = 4004

// "suspended" is separate from "down" because demoer pauses idle sessions on purpose.
export type SessionHealth = "healthy" | "degraded" | "suspended" | "down" | "unknown"
// No container id on purpose: this is the learner-facing shape.
export interface SessionContainerInfo { service: string; state: string; status: string }
export interface SessionContainersResponse { health: SessionHealth; containers: SessionContainerInfo[] }

export interface ExecHandle { execId: string; socket: Duplex }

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

export interface ResolvedTarget {
  host: string; port: number; path: string; protocol: "http" | "https"
  // False when `protocol` is a default guess. Only an unproven target may be flipped on a connection reset.
  protocolKnown: boolean
  // Session-scoped on purpose: a host port's protocol is only known while its container is alive, and ports are recycled.
  rememberProtocol: (protocol: "http" | "https") => void
}
