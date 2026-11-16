import { Hono } from "hono";
import { cors } from "hono/cors";
import { serveStatic } from "@hono/node-server/serve-static";
import { createNodeWebSocket } from "@hono/node-ws";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { existsSync } from "node:fs";
import { isAllowedOrigin } from "./config.js";
import { auth } from "./auth.js";
import { touchEnrollment } from "./classes.js";
import { isStudent } from "../../shared/roles.js";
import { logger } from "./debug.js";
import type { AppVariables } from "./http/context.js";
import { clientKey } from "./http/client-key.js";
import { createRateLimiter } from "./http/rate-limit.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { registerAuthoringRoutes } from "./routes/authoring.js";
import { registerClassRoutes } from "./routes/classes.js";
import { registerMeRoutes } from "./routes/me.js";
import { registerSessionRoutes } from "./routes/sessions.js";
import { registerTutorialRoutes } from "./routes/tutorials.js";
import { registerWebSocketRoutes } from "./routes/ws.js";
import { hostProxyMiddleware, PROXY_HOST_ENABLED } from "./sessions/proxy.js";

export const app = new Hono<{ Variables: AppVariables }>();
export const { wss, upgradeWebSocket } = createNodeWebSocket({ app });

// Must be registered before the other routes.
if (PROXY_HOST_ENABLED) {
    app.use("*", hostProxyMiddleware);
}

app.use(
    "/api/*",
    cors({
        origin: (origin) => (isAllowedOrigin(origin) ? origin : null),
        allowMethods: ["GET", "POST", "OPTIONS"],
        allowHeaders: ["Content-Type", "Authorization", "Cookie"],
        credentials: true,
    }),
);

// CSRF check: CORS only governs reading a response, and the SameSite=Lax cookie rides on a POST from a tutorial subdomain. A missing Origin is allowed on purpose (non-browser clients such as the CLI). /api/auth/* is included because better-auth's own check skipped a cookie-less POST to sign-in/anonymous.
const CSRF_SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

app.use("/api/*", async (c, next) => {
    if (CSRF_SAFE_METHODS.has(c.req.method)) return next();

    const origin = c.req.header("origin");
    if (origin && !isAllowedOrigin(origin)) {
        logger.warn(
            { origin, path: c.req.path, method: c.req.method },
            "rejected cross-origin write",
        );
        return c.json({ error: "forbidden" }, 403);
    }
    await next();
});

// better-auth's limiter is unusable here: it turns on only with NODE_ENV=production and keys on forwarded headers alone, so without a proxy every caller shares one bucket. Each prefix has its own bucket and covers its sub-paths.
const AUTH_RATE_LIMITED_PATHS = [
    "/api/auth/sign-in",
    "/api/auth/sign-up",
    "/api/auth/change-password",
    "/api/auth/change-email",
    "/api/auth/forget-password",
    "/api/auth/reset-password",
];
const authRateLimiter = createRateLimiter({ windowMs: 60_000, max: 10 });

app.use("/api/auth/*", async (c, next) => {
    const path = c.req.path;
    const bucket = AUTH_RATE_LIMITED_PATHS.find(
        (p) => path === p || path.startsWith(`${p}/`),
    );
    if (!bucket) return next();
    if (!authRateLimiter(`${clientKey(c)}|${bucket}`)) {
        logger.warn({ path, method: c.req.method }, "auth rate limit hit");
        // `message` (not `error`) matches better-auth's own error shape, so the auth client surfaces this the same way it does a rejected password.
        return c.json({ message: "Too many attempts — try again shortly" }, 429);
    }
    await next();
});

app.on(["POST", "GET"], "/api/auth/*", (c) => auth.handler(c.req.raw));

app.use("/api/*", async (c, next) => {
    const session = await auth.api
        .getSession({ headers: c.req.raw.headers })
        .catch(() => null);
    c.set("user", session?.user ?? null);
    c.set("authSession", session?.session ?? null);
    if (isStudent(session?.user)) touchEnrollment(session!.user.id);
    await next();
});

// Registered before the reader routes so the /api/authoring/* guard is in place first.
registerAuthoringRoutes(app);
registerTutorialRoutes(app);
registerAdminRoutes(app);
registerMeRoutes(app);
registerClassRoutes(app);
registerSessionRoutes(app);
registerWebSocketRoutes(app, upgradeWebSocket);

// This module is backend/src/app.ts or the bundle at backend/dist/index.js; frontend/dist is two levels up from both.
const FRONTEND_DIST = resolve(
    process.env.FRONTEND_DIST ??
        resolve(dirname(fileURLToPath(import.meta.url)), "../../frontend/dist"),
);

if (existsSync(FRONTEND_DIST)) {
    logger.info({ dir: FRONTEND_DIST }, "Serving frontend production build");
    app.use("/*", serveStatic({ root: FRONTEND_DIST }));
    // API and WS paths are excluded so they 404 instead of returning HTML.
    const indexFallback = serveStatic({
        path: "index.html",
        root: FRONTEND_DIST,
    });
    app.get("/*", async (c, next) => {
        const p = c.req.path;
        if (p.startsWith("/api/") || p.startsWith("/ws/")) {
            return next();
        }
        return indexFallback(c, next);
    });
} else {
    logger.warn(
        { dir: FRONTEND_DIST },
        "Frontend dist not found — skipping static serving (run `pnpm build` in frontend, or set FRONTEND_DIST)",
    );
}
