import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { anonymous, admin as adminPlugin } from "better-auth/plugins";
import { db, schema } from "./db/index.js";
import { ac, roles } from "./permissions.js";
import { PENDING_BAN_REASON } from "../../shared/roles.js";
import { recordEvent } from "./events.js";


// Secure cookies follow the public URL, not NODE_ENV, which nothing in a real install sets.
const PUBLIC_URL = process.env.BETTER_AUTH_URL || process.env.FRONTEND_URL || "";
const USE_SECURE_COOKIES = PUBLIC_URL.startsWith("https://");

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: "sqlite", schema }),
  // sendResetPassword is left unset on purpose: that keeps the public request-password-reset endpoint disabled.
  // autoSignIn is off because a new account is banned until approved, and the sign-up's own session would skip the admin plugin's ban check.
  emailAndPassword: { enabled: true, autoSignIn: false, revokeSessionsOnPasswordReset: true },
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
      bannedUserMessage: "This account is not enabled. A new account must be approved by an administrator first.",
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
              banReason: isAnon ? null : PENDING_BAN_REASON,
            },
          };
        },
      },
    },
    session: {
      create: {
        // A new session row is created on every sign-in — the closest thing to a "user joined" signal.
        after: async (session) => {
          recordEvent({ type: "user.join", userId: session.userId });
        },
      },
    },
  },
});

export type AuthUser = typeof auth.$Infer.Session.user;
export type AuthSession = typeof auth.$Infer.Session.session;
