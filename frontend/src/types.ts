export * from "@shared/types"
import type { MineSessionResponse, SessionInfoResponse } from "@shared/types"

export type SessionCheckResponse = SessionInfoResponse
export type ActiveSessionSummary = MineSessionResponse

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

export interface ClassSummary {
  id: string
  name: string
  inviteCode: string
  tutorialSlugs: string[]
  status: "active" | "ended"
  // Whether the invite code still admits new students. Students already enrolled keep their access when this is false.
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

/** Only for hiding UI that would fail; every route enforces its own rules. */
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

/** `blocking` is the subset that stopped the save; `lint` is everything. */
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
