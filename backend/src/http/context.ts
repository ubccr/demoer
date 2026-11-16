import type { Hono } from "hono";
import type { AuthUser, AuthSession } from "../auth.js";
import type { Session } from "../types.js";

/** Defined here, not in types.ts, to avoid an import cycle (types -> auth -> db -> schema -> types). */
export type AppVariables = {
    // Set by the terminal WebSocket route between its auth step and the upgrade.
    pending: Session;
    user: AuthUser | null;
    authSession: AuthSession | null;
};

export type App = Hono<{ Variables: AppVariables }>;
