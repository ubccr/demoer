import { sql } from "drizzle-orm"
import { sqliteTable, text, integer, blob, index, uniqueIndex } from "drizzle-orm/sqlite-core"
import type { ExposedPort, SessionStatusValue } from "../types.js"

// ---------------------------------------------------------------------------
// better-auth core tables.
// JS property names (camelCase) must match better-auth's field names — the
// drizzle adapter resolves fields by property key, not DB column name.
// ---------------------------------------------------------------------------

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  // admin plugin: role + ban fields. Roles: admin | teacher | user | student.
  role: text("role").notNull().default("user"),
  banned: integer("banned", { mode: "boolean" }),
  banReason: text("ban_reason"),
  banExpires: integer("ban_expires", { mode: "timestamp" }),
  // Deprecated (superseded by `banned`); retained to keep the migration additive.
  disabled: integer("disabled", { mode: "boolean" }).notNull().default(true),
  // anonymous plugin
  isAnonymous: integer("is_anonymous", { mode: "boolean" }),
})

export const session = sqliteTable("session", {
  id: text("id").primaryKey(),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  // admin plugin: set when an admin is impersonating this session.
  impersonatedBy: text("impersonated_by"),
})

export const account = sqliteTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp" }),
  refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp" }),
  scope: text("scope"),
  password: text("password"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
})

export const verification = sqliteTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).$defaultFn(() => new Date()),
})

// ---------------------------------------------------------------------------
// demoer classroom tables
// ---------------------------------------------------------------------------

// `class` is a reserved word in JS, so the export is `classroom`.
export const classroom = sqliteTable("class", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  name: text("name").notNull(),
  teacherId: text("teacher_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  inviteCode: text("invite_code").notNull().unique(),
  tutorialSlugs: text("tutorial_slugs", { mode: "json" }).notNull().$type<string[]>(),
  status: text("status").notNull().default("active"), // active | ended
  // Whether the invite code still admits *new* students. Teachers flip this to
  // close the roster once everyone is in; already-enrolled students keep working
  // (see joinClass). Independent of `status` — a closed class is still running.
  joinOpen: integer("join_open", { mode: "boolean" }).notNull().default(true),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  endedAt: integer("ended_at", { mode: "timestamp" }),
})

export const enrollment = sqliteTable(
  "enrollment",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    classId: text("class_id").notNull().references(() => classroom.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    displayName: text("display_name").notNull(),
    joinedAt: integer("joined_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  },
  (t) => [uniqueIndex("uniq_class_user").on(t.classId, t.userId)],
)

export const tutorialSession = sqliteTable("tutorial_session", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  classId: text("class_id").notNull().references(() => classroom.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  slug: text("slug").notNull(),
  startedAt: integer("started_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  endedAt: integer("ended_at", { mode: "timestamp" }),
  liveSessionId: text("live_session_id"),
})

// A durable, restart-surviving tutorial instance. Distinct from better-auth's
// `session` (auth) and `tutorial_session` (class-history tracking): this row is
// the source of truth for a live set of containers and their suspend/stop state.
// Container IDs are intentionally NOT stored — they change on reset/restart and
// are re-derived from Docker via getSessionContainers(id).
export const liveSession = sqliteTable("live_session", {
  id: text("id").primaryKey(), // sessionId UUID == compose project suffix (demoer-<id>)
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  classId: text("class_id").references(() => classroom.id, { onDelete: "cascade" }),
  slug: text("slug").notNull(),
  composePath: text("compose_path").notNull(),
  primaryService: text("primary_service").notNull(),
  serviceNames: text("service_names", { mode: "json" }).notNull().$type<string[]>(),
  shells: text("shells", { mode: "json" }).notNull().$type<Record<string, string>>(),
  // Per-service exec user from the `demoer.user` compose label. Empty string =>
  // exec as the image's default user. Defaults to {} for rows created before this column.
  users: text("users", { mode: "json" }).notNull().default(sql`'{}'`).$type<Record<string, string>>(),
  // Per-service exec working directory from the `demoer.workdir` compose label. Empty
  // string => exec in the image's default workdir. Defaults to {} for pre-column rows.
  workdirs: text("workdirs", { mode: "json" }).notNull().default(sql`'{}'`).$type<Record<string, string>>(),
  exposedPorts: text("exposed_ports", { mode: "json" }).notNull().$type<ExposedPort[]>(),
  // 1-based tutorial page the reader is currently viewing. Updated as they
  // navigate; surfaced on the admin status page. Defaults to 1.
  currentPage: integer("current_page").notNull().default(1),
  status: text("status").notNull().default("running").$type<SessionStatusValue>(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  lastActiveAt: integer("last_active_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
})

// ---------------------------------------------------------------------------
// Authored tutorials.
//
// The database is authoritative for prose, metadata, and the *text* of the
// compose file. The build context (Dockerfiles, scripts, seed data, tarballs)
// stays on disk under content/<slug>/container/, because `build:` needs a real
// directory and one of these trees is 137 MB. The compose text is mirrored back
// to that directory on save so `docker compose up` and `composePath` are
// unchanged — see compose-mirror.ts.
//
// Tutorials that exist only on disk keep working and stay readable; a row here
// simply takes precedence for its slug.
// ---------------------------------------------------------------------------

export const tutorial = sqliteTable("tutorial", {
  // Surrogate key so pages and assets survive a slug rename without relying on
  // ON UPDATE CASCADE, which drizzle-kit will not generate.
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull().default(""),
  description: text("description").notNull().default(""),
  difficulty: text("difficulty").notNull().default(""),
  tags: text("tags", { mode: "json" }).notNull().default(sql`'[]'`).$type<string[]>(),
  // config.yml `primary`: the service whose terminal opens first.
  primaryService: text("primary_service").notNull().default(""),

  // Authoritative text of container/docker-compose.yml.
  composeText: text("compose_text").notNull().default(""),
  // sha256 of the bytes last successfully written to disk. This is what tells
  // "the file on disk is ours" apart from "someone edited it behind our back".
  composeMirrorHash: text("compose_mirror_hash"),
  composeMirroredAt: integer("compose_mirrored_at", { mode: "timestamp" }),
  // Set when the mirror write failed (a read-only content dir, for example).
  // Non-null blocks publishing: a tutorial whose compose is not on disk would
  // launch stale containers.
  composeMirrorError: text("compose_mirror_error"),

  status: text("status").notNull().default("draft").$type<"draft" | "published">(),
  authorId: text("author_id").references(() => user.id, { onDelete: "set null" }),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),

  // Optimistic-concurrency counters, one per independently editable document.
  // Kept separate so a compose edit never falsely conflicts with someone else
  // fixing a typo on page 2.
  configRev: integer("config_rev").notNull().default(1),
  composeRev: integer("compose_rev").notNull().default(1),
  // Bumped by structural page changes only: create, delete, reorder.
  pagesRev: integer("pages_rev").notNull().default(1),

  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
})

export const tutorialPage = sqliteTable("tutorial_page", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  tutorialId: text("tutorial_id").notNull().references(() => tutorial.id, { onDelete: "cascade" }),
  // Dense 1..N, rewritten wholesale by the reorder endpoint in one transaction.
  // Deliberately a plain ordinal rather than a fractional sort key: `?page=N` and
  // live_session.current_page are already 1-based ordinals, and tutorials have a
  // handful of pages, so a full rewrite is cheaper than rebalancing logic.
  // The index is non-unique so reorder can assign 1..N in a single pass.
  position: integer("position").notNull(),
  // Optional nav label; empty renders as "Page N".
  title: text("title").notNull().default(""),
  content: text("content").notNull().default(""),
  rev: integer("rev").notNull().default(1),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
}, (t) => [index("idx_tutorial_page_order").on(t.tutorialId, t.position)])

// Images referenced from page markdown. Stored as blobs rather than files so
// there is no path to traverse: lookup is an exact match on (tutorialId, name).
export const tutorialAsset = sqliteTable("tutorial_asset", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  tutorialId: text("tutorial_id").notNull().references(() => tutorial.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  // Sniffed from magic bytes on upload, never taken from the client.
  contentType: text("content_type").notNull(),
  size: integer("size").notNull(),
  sha256: text("sha256").notNull(), // doubles as the strong ETag
  data: blob("data", { mode: "buffer" }).notNull(),
  uploadedBy: text("uploaded_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
}, (t) => [uniqueIndex("uniq_tutorial_asset_name").on(t.tutorialId, t.name)])

/**
 * The last few saved versions of an editable document, for the History tab.
 *
 * One table for both kinds of document rather than one per kind: they are read
 * by the same screen, pruned by the same rule, and differ only in how the
 * document is addressed. `pageId` is null for the compose file, which is the
 * only per-tutorial document.
 *
 * `content` is the text as saved, so the newest row always equals what the
 * editor currently holds. That costs one duplicate copy and buys a list where
 * every row means the same thing — a version somebody saved — instead of a list
 * of things that used to be true.
 *
 * Deliberately not a full audit log. It keeps a fixed number of versions per
 * document (see MAX_REVISIONS_PER_DOC) and prunes on write, because page
 * content is capped at 512 KB and an unbounded history of a 200-page tutorial
 * would dwarf everything else in the database.
 */
export const documentRevision = sqliteTable("document_revision", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  tutorialId: text("tutorial_id").notNull().references(() => tutorial.id, { onDelete: "cascade" }),
  kind: text("kind").notNull().$type<"page" | "compose">(),
  // Set for a page, null for the compose file. Cascades, so deleting a page
  // takes its history with it.
  pageId: text("page_id").references(() => tutorialPage.id, { onDelete: "cascade" }),
  // The revision number this text was written as, shown in the list.
  rev: integer("rev").notNull(),
  content: text("content").notNull(),
  savedBy: text("saved_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().$defaultFn(() => new Date()),
}, (t) => [index("idx_document_revision_doc").on(t.tutorialId, t.kind, t.pageId, t.createdAt)])

export type User = typeof user.$inferSelect
export type Classroom = typeof classroom.$inferSelect
export type Enrollment = typeof enrollment.$inferSelect
export type TutorialSession = typeof tutorialSession.$inferSelect
export type LiveSession = typeof liveSession.$inferSelect
export type Tutorial = typeof tutorial.$inferSelect
export type TutorialPageRow = typeof tutorialPage.$inferSelect
export type TutorialAsset = typeof tutorialAsset.$inferSelect
export type DocumentRevision = typeof documentRevision.$inferSelect
