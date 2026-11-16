import type { Duplex } from "node:stream"
import type { ExposedPort } from "../../shared/types.js"

export * from "../../shared/types.js"

export interface TutorialSessionInfo { composePath: string; primary: string; serviceNames: string[]; shells: Map<string, string>; users: Map<string, string>; workdirs: Map<string, string> }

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

export interface ExecHandle { execId: string; socket: Duplex }

export interface ResolvedTarget {
  host: string; port: number; path: string; protocol: "http" | "https"
  // False when `protocol` is a default guess. Only an unproven target may be flipped on a connection reset.
  protocolKnown: boolean
  // Session-scoped on purpose: a host port's protocol is only known while its container is alive, and ports are recycled.
  rememberProtocol: (protocol: "http" | "https") => void
}
