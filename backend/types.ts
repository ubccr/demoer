import type { Duplex } from "node:stream"

// --- Tutorial types ---
export interface TutorialPage { page: number; content: string }
export interface TutorialMeta { slug: string; title: string; description: string; difficulty: string; tags: string[] }
export interface TutorialWithPages extends TutorialMeta { pages: TutorialPage[] }
export interface TutorialSessionInfo { composePath: string; primary: string; serviceNames: string[]; shells: Map<string, string>; users: Map<string, string>; workdirs: Map<string, string> }

// --- Session types ---
export interface ExposedPort { service: string; port: number }
export interface ProxyConfig { hostEnabled: boolean; hostDomain: string; backendPort: number; shortSessionId: string }
export interface PendingSession {
  composePath: string; slug: string; shells: Map<string, string>; users: Map<string, string>; workdirs: Map<string, string>
  primaryService: string; serviceNames: string[]
  containers: Map<string, string>; portCache: Map<string, number>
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
export interface ResolvedTarget { host: string; port: number; path: string; protocol: "http" | "https" }
