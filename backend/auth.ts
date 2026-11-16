import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { anonymous, admin as adminPlugin } from "better-auth/plugins";
import { APIError } from "better-auth/api";
import { eq } from "drizzle-orm";
import { db, schema } from "./db/index.js";
import { ac, roles } from "./permissions.js";
import { recordEvent } from "./events.js";

const PENDING_MESSAGE = "Your account is awaiting administrator approval.";

// Whether session cookies get the Secure flag. This used to test
// NODE_ENV === "production", but nothing sets NODE_ENV — not the image,
// not either env example — so it was false in real installs and
// deployments served session cookies without Secure. The deployment URL is the
// honest signal: if users reach the app over https, its cookie is https-only.
// Plain-http deployments (the packaged default) are unaffected, since a Secure
// cookie would simply never be stored there.
const PUBLIC_URL = process.env.BETTER_AUTH_URL || process.env.FRONTEND_URL || "";
const USE_SECURE_COOKIES = PUBLIC_URL.startsWith("https://");

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: "sqlite", schema }),
  // No sendResetPassword: demoer sends no email, so the public "forgot
  // password" request stays off. Links come from admin-bootstrap.ts instead and
  // finish through the stock /reset-password endpoint.
  emailAndPassword: { enabled: true, revokeSessionsOnPasswordReset: true },
  session: {
    // 24 hours (seconds). Class expiry is enforced separately (see classes.ts sweeper).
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
          // Anonymous accounts are "student" (class-scoped) and auto-enabled.
          // Every other registration is a "user" (full tutorial access) banned
          // until an admin approves it. Registering never grants admin: that
          // account comes from admin-bootstrap.ts.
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
