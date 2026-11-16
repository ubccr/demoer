import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { anonymous, admin as adminPlugin } from "better-auth/plugins";
import { APIError } from "better-auth/api";
import { eq } from "drizzle-orm";
import { db, schema } from "./db/index.js";
import { ac, roles } from "./permissions.js";
import { recordEvent } from "./events.js";

const PENDING_MESSAGE = "Your account is awaiting administrator approval.";

// Secure cookies follow the public URL, not NODE_ENV, which nothing in a real install sets.
const PUBLIC_URL = process.env.BETTER_AUTH_URL || process.env.FRONTEND_URL || "";
const USE_SECURE_COOKIES = PUBLIC_URL.startsWith("https://");

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: "sqlite", schema }),
  // sendResetPassword is left unset on purpose: that keeps the public request-password-reset endpoint disabled.
  emailAndPassword: { enabled: true, revokeSessionsOnPasswordReset: true },
  session: {
    // 24 hours. Class expiry is enforced separately by the classes.ts sweeper.
    expiresIn: 60 * 60 * 24,
  },
  trustedOrigins: [process.env.FRONTEND_URL || "http://localhost:3000"],
  advanced: { useSecureCookies: USE_SECURE_COOKIES },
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
          return {
            data: {
              ...userData,
              role: isAnon ? "student" : "user",
              isAnonymous: isAnon, // explicit false for registered → clean admin filtering
              banned: !isAnon,
              banReason: isAnon ? null : "Pending administrator approval",
            },
          };
        },
      },
    },
    session: {
      create: {
        // Also covers the auto sign-in right after registration, which the admin plugin's ban check misses.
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
        // A new session row is created on every sign-in (and the auto sign-in after registration) — the closest thing to a "user joined" signal.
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

// Class-scoped accounts (anonymous join). Only these are limited to a class's tutorials; registered users/teachers/admins see everything.
export function isStudent(
  user:
    | { role?: string | null; isAnonymous?: boolean | null }
    | null
    | undefined,
): boolean {
  return user?.role === "student" || user?.isAnonymous === true;
}
