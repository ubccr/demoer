import type { Hono } from "hono";
import type { AuthUser, AuthSession } from "../auth.js";
import type { PendingSession } from "../types.js";

/** Defined here, not in types.ts, to avoid an import cycle (types -> auth -> db -> schema -> types). */
export type AppVariables = {
    pending: PendingSession;
    user: AuthUser | null;
    authSession: AuthSession | null;
};

export type App = Hono<{ Variables: AppVariables }>;
