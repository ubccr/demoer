import type { Duplex } from "node:stream"
import type { ExposedPort, SessionStatusValue } from "../../shared/types.js"

export * from "../../shared/types.js"

/** Where a terminal attaches. Empty `user` or `workdir` means the image's default, as with `docker exec`. */
export interface TerminalTarget { containerId: string; shell: string; user: string; workdir: string }

export interface Session {
  slug: string
  userId: string
  // Set when a class student launched it.
  classId?: string
  status: SessionStatusValue
  primaryService: string
  // Services with a terminal (not `demoer.exec: "false"`), in tab order.
  terminals: Map<string, TerminalTarget>
  // Every service's container id; the proxy also reaches services that have no terminal.
  containers: Map<string, string>
  // Keyed "service:containerPort". Docker reassigns host ports across a stop/start, so both caches are cleared on every transition that can rebind ports.
  portCache: Map<string, number>
  protocolCache: Map<string, "http" | "https">
  exposedPorts: ExposedPort[]
}

export interface ExecHandle { execId: string; socket: Duplex }

export interface ResolvedTarget { host: string; port: number; path: string; protocol: "http" | "https" }
