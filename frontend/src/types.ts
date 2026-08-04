/**
 * WebSocket close code meaning the container behind a terminal is not running.
 *
 * Mirrors WS_CONTAINER_DEAD in backend/types.ts. Unlike 1011 this is terminal:
 * retrying cannot help until the compose file is fixed, so the client stops and
 * shows the close reason instead of backing off ten times in silence.
 */
export const WS_CONTAINER_DEAD = 4004

/** Aggregate container state for a session. Mirrors backend/types.ts. */
export type SessionHealth = "healthy" | "degraded" | "suspended" | "down" | "unknown"

export interface SessionContainerInfo {
  service: string
  /** Docker's state: running, exited, created, restarting, paused, dead. */
  state: string
  /** Docker's human summary, e.g. "Exited (1) 2 minutes ago". */
  status: string
}

export interface SessionContainersResponse {
  health: SessionHealth
  containers: SessionContainerInfo[]
}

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
  | "tutorial.create"
  | "tutorial.update"
  | "tutorial.publish"
  | "tutorial.unpublish"
  | "compose.save"
  | "asset.upload"
  | "asset.delete"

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

export interface AuthoringLimits {
  maxPageBytes: number
  maxComposeBytes: number
  maxAssetBytes: number
  maxAssetsPerTutorial: number
  maxAssetBytesPerTutorial: number
  maxPagesPerTutorial: number
  maxTutorialsPerAuthor: number
}

/**
 * What the server will let this user do. Purely for hiding UI that would fail —
 * every route enforces its own rules and never trusts these values back.
 */
export interface Capabilities {
  canAuthor: boolean
  canEditCompose: boolean
  /** Admin only: save a compose file that still has lint errors. */
  canOverrideComposeLint: boolean
  composeEditingEnabled: boolean
  limits: AuthoringLimits
}

export interface MeResponse {
  user: { id: string; name: string; role: string; isAnonymous: boolean } | null
  activeClass: { id: string; name: string; expiresAt: string; displayName: string } | null
  capabilities?: Capabilities
}

// --- Authoring ---

export type AuthoringStatus = "draft" | "published" | "disk"

export interface AuthoringSummary {
  slug: string
  title: string
  description: string
  difficulty: string
  tags: string[]
  status: AuthoringStatus
  pageCount: number
  assetCount: number
  updatedAt: number | null
  mirrorState: string | null
  mirrorError: string | null
  /** False for tutorials that exist only on disk; import them to edit. */
  editable: boolean
}

export interface AuthoringLibrary {
  tutorials: AuthoringSummary[]
  contentDir: string
}

export interface AuthoringPageSummary {
  id: string
  position: number
  title: string
  bytes: number
  rev: number
  updatedAt: number | null
}

export interface TutorialAssetMeta {
  id: string
  name: string
  contentType: string
  size: number
  sha256: string
  createdAt: string
}

export interface AuthoringDetail extends AuthoringSummary {
  primary: string
  configRev: number
  composeRev: number
  pagesRev: number
  pages: AuthoringPageSummary[]
  assets: TutorialAssetMeta[]
  mirror: { state: string; present: boolean; size: number | null }
}

/** One saved version of a page or the compose file, for the History tab. */
export interface RevisionSummary {
  id: string
  rev: number
  bytes: number
  savedBy: { id: string; name: string } | null
  createdAt: number
}

export interface RevisionList {
  /** How many versions the server keeps per document. */
  kept: number
  revisions: RevisionSummary[]
}

export interface AuthoringPageDoc {
  id: string
  position: number
  title: string
  content: string
  rev: number
  updatedAt: number | null
}

export interface ComposeDoc {
  text: string
  rev: number
  /** The settings' primary service; two lint rules depend on it. */
  primaryService: string
  /** True when the caller can teach AND the server flag is on. */
  editable: boolean
  /** Admin only: save anyway when the lint reports errors. */
  canOverrideLint: boolean
  composeEditingEnabled: boolean
  lint: import("@shared/compose-lint").LintFinding[]
  disk: {
    state: "in-sync" | "missing" | "stale" | "drift"
    present: boolean
    size: number | null
    mtime: number | null
    diskText?: string
  }
  mirrorError: string | null
  buildContext: { name: string; size: number; dir: boolean }[]
  liveSessions: number
}

/** The 409 body every revision-guarded save can return. */
export interface ConflictResponse {
  error: "conflict"
  code: "stale_revision"
  doc: string
  yourRev: number
  currentRev: number
  current: Record<string, unknown> & { rev: number }
}

/**
 * A compose save refused because the lint found errors. `blocking` is the
 * subset that stopped it; `lint` is everything, so the findings panel can be
 * refreshed from the same response.
 */
export interface LintBlockResponse {
  error: string
  code: "lint_errors"
  lint: import("@shared/compose-lint").LintFinding[]
  blocking: import("@shared/compose-lint").LintFinding[]
  /** Whether this caller may acknowledge the findings and save anyway. */
  canOverride: boolean
}

export function isLintBlock(body: unknown): body is LintBlockResponse {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { code?: unknown }).code === "lint_errors"
  )
}

export function isConflict(body: unknown): body is ConflictResponse {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { code?: unknown }).code === "stale_revision"
  )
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
