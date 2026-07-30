import { sql } from "drizzle-orm"
import { sqliteTable, text, integer, uniqueIndex } from "drizzle-orm/sqlite-core"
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

export type User = typeof user.$inferSelect
export type Classroom = typeof classroom.$inferSelect
export type Enrollment = typeof enrollment.$inferSelect
export type TutorialSession = typeof tutorialSession.$inferSelect
export type LiveSession = typeof liveSession.$inferSelect
