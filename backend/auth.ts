import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { anonymous, admin as adminPlugin } from "better-auth/plugins";
import { APIError } from "better-auth/api";
import { eq } from "drizzle-orm";
import { db, schema } from "./db/index.js";
import { ac, roles } from "./permissions.js";
import { recordEvent } from "./events.js";

const PENDING_MESSAGE = "Your account is awaiting administrator approval.";

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: "sqlite", schema }),
  emailAndPassword: { enabled: true },
  session: {
    // 24 hours (seconds). Class expiry is enforced separately (see classes.ts sweeper).
    expiresIn: 60 * 60 * 24,
  },
  trustedOrigins: [process.env.FRONTEND_URL || "http://localhost:3000"],
  advanced: { useSecureCookies: process.env.NODE_ENV === "production" },
  plugins: [
    anonymous(),
    adminPlugin({
      ac,
      roles,
      adminRoles: ["admin"],
      defaultRole: "user",
      bannedUserMessage: PENDING_MESSAGE,
    }),
  ],
  databaseHooks: {
    user: {
      create: {
        before: async (userData) => {
          const isAnon = userData.isAnonymous === true;
          const existing = await db
            .select({ id: schema.user.id })
            .from(schema.user)
            .limit(1);
          const isFirst = existing.length === 0;
          const approved = isFirst || isAnon;
          // First account is the admin. Anonymous accounts are "student"
          // (class-scoped) and auto-enabled. Every other registration is a
          // "user" (full tutorial access) banned until an admin approves it.
          return {
            data: {
              ...userData,
              role: isFirst ? "admin" : isAnon ? "student" : "user",
              isAnonymous: isAnon, // explicit false for registered → clean admin filtering
              banned: !approved,
              banReason: approved ? null : "Pending administrator approval",
            },
          };
        },
      },
    },
    session: {
      create: {
        // Block session creation (sign-up and sign-in) for banned/unapproved
        // accounts. Mirrors the admin plugin's sign-in ban check, but also
        // covers the auto-sign-in that happens right after registration.
        before: async (sessionData) => {
          const [u] = await db
            .select({
              banned: schema.user.banned,
              banExpires: schema.user.banExpires,
            })
            .from(schema.user)
            .where(eq(schema.user.id, sessionData.userId))
            .limit(1);
          const stillBanned =
            u?.banned && (!u.banExpires || u.banExpires.getTime() > Date.now());
          if (stillBanned) {
            throw new APIError("FORBIDDEN", {
              message: PENDING_MESSAGE,
            });
          }
          return { data: sessionData };
        },
        // A new session row is created on every sign-in (and the auto sign-in
        // after registration) — the closest thing to a "user joined" signal.
        after: async (session) => {
          recordEvent({ type: "user.join", userId: session.userId });
        },
      },
    },
  },
});

export type AuthUser = typeof auth.$Infer.Session.user;
export type AuthSession = typeof auth.$Infer.Session.session;

export function canTeach(
  user: { role?: string | null } | null | undefined,
): boolean {
  return user?.role === "admin" || user?.role === "teacher";
}

export function isAdmin(
  user: { role?: string | null } | null | undefined,
): boolean {
  return user?.role === "admin";
}

// Class-scoped accounts (anonymous join). Only these are limited to a class's
// tutorials; registered users/teachers/admins see everything.
export function isStudent(
  user:
    | { role?: string | null; isAnonymous?: boolean | null }
    | null
    | undefined,
): boolean {
  return user?.role === "student" || user?.isAnonymous === true;
}
