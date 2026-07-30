export interface TutorialPage {
  page: number
  content: string
}

export interface TutorialMeta {
  slug: string
  title: string
  description: string
  difficulty: string
  tags: string[]
}

export interface TutorialWithPages extends TutorialMeta {
  pages: TutorialPage[]
}

export interface ExposedPort {
  service: string
  port: number
}

export interface ProxyConfig {
  hostEnabled: boolean
  hostDomain: string
  backendPort: number
  shortSessionId: string
}

export type SessionStatusValue = "creating" | "running" | "suspended" | "stopped" | "stopping"

export interface SessionResponse {
  sessionId: string
  services?: string[]
  primary?: string
  exposedPorts?: ExposedPort[]
  proxyConfig?: ProxyConfig
  status?: SessionStatusValue
}

export interface SessionCheckResponse {
  services: string[]
  primary: string
  exposedPorts?: ExposedPort[]
  proxyConfig?: ProxyConfig
  status?: SessionStatusValue
}

// A live session belonging to the current user (GET /api/sessions/mine).
export interface ActiveSessionSummary {
  id: string
  slug: string
  status: SessionStatusValue
  exposedPorts: ExposedPort[]
  proxyConfig: ProxyConfig
}

// --- Status (admin) types ---
export interface ContainerStatus {
  id: string
  name: string
  service: string
  image: string
  state: string
  status: string
  createdAt: number
  memUsage: number | null
  memLimit: number | null
  cpuPercent: number | null
}

export interface SessionStatus {
  sessionId: string
  project: string
  slug: string | null
  createdAt: number
  running: boolean
  active: boolean
  suspended: boolean
  stopped: boolean
  user: { id: string; name: string; role: string } | null
  className: string | null
  currentPage: number | null
  containers: ContainerStatus[]
}

export interface HostStatus {
  hostname: string
  platform: string
  arch: string
  cpuCount: number
  loadAvg: [number, number, number]
  uptime: number
  memTotal: number
  memUsed: number
  memFree: number
}

export interface DockerStatus {
  serverVersion: string
  containersRunning: number
  containersTotal: number
  images: number
  memTotal: number
}

export interface StatusResponse {
  host: HostStatus
  docker: DockerStatus
  sessions: SessionStatus[]
  generatedAt: number
}

// --- Activity events (admin) ---
export type ActivityEventType =
  | "user.join"
  | "tutorial.start"
  | "tutorial.ready"
  | "tutorial.resume"
  | "tutorial.pause"
  | "tutorial.stop"
  | "tutorial.reset"
  | "tutorial.delete"

export interface ActivityEvent {
  id: number
  at: number
  type: ActivityEventType
  userId: string | null
  userName: string | null
  userRole: string | null
  sessionId: string | null
  slug: string | null
  detail: string | null
}

export interface EventsResponse {
  events: ActivityEvent[]
  generatedAt: number
}

// --- Classes ---
export interface ClassSummary {
  id: string
  name: string
  inviteCode: string
  tutorialSlugs: string[]
  status: "active" | "ended"
  // Whether the invite code still admits new students. Students already
  // enrolled keep their access when this is false.
  joinOpen: boolean
  createdAt: string
  expiresAt: string
  endedAt: string | null
  studentCount: number
  // Owner's display name; shown to admins who see every teacher's classes.
  teacherName: string | null
}

export interface ClassStudent {
  userId: string
  displayName: string
  joinedAt: string
  lastSeenAt: string
  tutorialsStarted: number
  currentTutorial: string | null
}

export interface ClassDetail {
  class: Omit<ClassSummary, "studentCount" | "teacherName">
  students: ClassStudent[]
  totals: { joined: number; started: number; inTutorial: number }
}

export interface MeResponse {
  user: { id: string; name: string; role: string; isAnonymous: boolean } | null
  activeClass: { id: string; name: string; expiresAt: string; displayName: string } | null
}

export interface JoinResponse {
  classId: string
  className: string
  displayName: string
  resumed?: boolean
}

export interface AdminUser {
  id: string
  name: string
  email: string
  role: string | null
  banned: boolean | null
  createdAt: string | Date
}
