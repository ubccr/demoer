import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { serve } from "@hono/node-server";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { db } from "./db/index.js";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { createNodeWebSocket } from "@hono/node-ws";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { existsSync } from "node:fs";
import {
    execSession,
    resizeExec,
    composeUp,
    getSessionContainers,
    getSessionContainerStates,
    isContainerRunning,
    summariseHealth,
    getContainerLogs,
    getDemoerContainerInfo,
} from "./docker.js";
import {
    createPendingSession,
    markSessionRunning,
    getSession,
    getSessionStatus,
    acquireSession,
    releaseSession,
    deleteSession,
    resetSession,
    setSessionPage,
    getPersistedSessionOwnership,
    rehydrateSessions,
    idleSweep,
    findUserSessionForSlug,
    getSessionsForUser,
    teardownSessionsForUser,
    subscribeSessionEvents,
    sessionShortId,
    getSessionOwner,
    discoverExposedPorts,
} from "./sessions.js";
import { WS_CONTAINER_DEAD } from "./types.js";
import type {
    PendingSession,
    ProxyConfig,
    SessionResponse,
    SessionInfoResponse,
    MineSessionResponse,
    SessionContainersResponse,
} from "./types.js";
import {
    getOrCreateTerminal,
    attachClient,
    detachClient,
    writeInput,
    listTerminals,
    killTerminal,
    subscribeTerminalEvents,
    type LiveTerminal,
} from "./terminals.js";
import { createRateLimiter } from "./rate-limit.js";
import { createWakeLatch } from "./sse.js";
import { listTutorials, getTutorial, getSessionInfo, isDraftTutorial } from "./tutorials.js";
import { getDbTutorialBySlug, getDbAsset } from "./tutorial-store.js";
import { startPresenceSweeper } from "./presence.js";
import {
    importContent,
    formatImportResults,
    parseImportArgs,
    listUnimportedSlugs,
} from "./tutorial-import.js";
import {
    registerAuthoringRoutes,
    COMPOSE_EDITING_ENABLED,
    LIMITS,
} from "./authoring.js";
import type { AppVariables } from "./authoring.js";
import { getStatus } from "./status.js";
import { getRecentEvents } from "./events.js";
import { auth, canTeach, isAdmin, isStudent } from "./auth.js";
import type { AuthUser } from "./auth.js";
import {
    createClass,
    listClassesForTeacher,
    getClassDetail,
    getOwnedClass,
    joinClass,
    endClass,
    extendClass,
    deleteClass,
    setClassJoinOpen,
    getActiveEnrollmentForUser,
    findExpiredActiveClasses,
    teacherOwnsClass,
} from "./classes.js";
import {
    recordTutorialStart,
    closeStaleOpenTutorialSessions,
} from "./tracking.js";
import {
    publishLaunch,
    subscribeLaunch,
    parseComposeLine,
} from "./launch-progress.js";
import type { LaunchEvent } from "./launch-progress.js";
import { sessionLog, wsLog, logger } from "./debug.js";
import { STATUS_CODES } from "node:http";
import { bootstrapAdmin, runCreateAdmin, runResetLink } from "./admin-bootstrap.js";
import {
    hostProxyMiddleware,
    handleHostProxyUpgrade,
    PROXY_HOST_ENABLED,
    PROXY_HOST_DOMAIN,
} from "./proxy.js";

const CLASS_SWEEP_INTERVAL_MS = 30_000;
const IDLE_SWEEP_INTERVAL_MS = 60_000;
const SSE_HEARTBEAT_MS = 25_000;

async function sweepExpiredClasses(): Promise<void> {
    try {
        const expired = await findExpiredActiveClasses();
        for (const classId of expired) {
            logger.info({ classId }, "auto-ending expired class");
            await endClass(classId);
        }
    } catch (err) {
        logger.error({ err }, "class sweep failed");
    }
}

const port = Number(process.env.BACKEND_PORT) || 3001;
// Unset means every interface. Set 127.0.0.1 behind a same-host proxy so tutorial containers cannot reach the backend directly.
const hostname = process.env.BACKEND_HOST?.trim() || undefined;
const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:3000";

const WS_OPEN = 1;

// Proxy subdomains are deliberately not allowed: they serve learner-controlled content and are same-site, so they would read the API (invite codes included) as whoever visited.
function isAllowedOrigin(origin: string): boolean {
    return origin === FRONTEND_URL;
}

function buildProxyConfig(sessionId: string): ProxyConfig {
    return {
        hostEnabled: PROXY_HOST_ENABLED,
        hostDomain: PROXY_HOST_DOMAIN,
        backendPort: port,
        shortSessionId: sessionShortId(sessionId),
    };
}

const app = new Hono<{ Variables: AppVariables }>();
const { wss, upgradeWebSocket } = createNodeWebSocket({ app });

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
    await next();
});

// Registered before the reader routes so the /api/authoring/* guard is in place first.
registerAuthoringRoutes(app);

app.get("/api/tutorials", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const all = listTutorials({ includeDrafts: canTeach(user) });
    // Only class students are scoped; registered users/teachers/admins see all.
    if (!isStudent(user)) return c.json(all);
    const enr = await getActiveEnrollmentForUser(user.id);
    if (!enr) return c.json([]);
    const allowed = new Set(enr.class.tutorialSlugs);
    return c.json(all.filter((t) => allowed.has(t.slug)));
});

app.get("/api/tutorials/:slug", async (c) => {
    const user = c.get("user");
    if (!user) return c.json(null, 401);
    const slug = c.req.param("slug");
    if (isStudent(user)) {
        const enr = await getActiveEnrollmentForUser(user.id);
        if (!enr || !enr.class.tutorialSlugs.includes(slug))
            return c.json({ error: "forbidden" }, 403);
    }
    // A draft is hidden from non-staff, except from someone who already has it running, so un-publishing never breaks a session.
    if (
        isDraftTutorial(slug) &&
        !canTeach(user) &&
        !(await findUserSessionForSlug(user.id, slug))
    ) {
        return c.json(null, 404);
    }
    const tutorial = getTutorial(slug);
    if (!tutorial) return c.json(null, 404);
    return c.json(tutorial);
});

// Not under /api/authoring: learners read this, under the same access rules as the tutorial.
app.get("/api/content/:slug/assets/:name", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const slug = c.req.param("slug");
    const name = c.req.param("name");

    // Class students are scoped to their class's tutorials, or they could enumerate images from material they were never given.
    if (isStudent(user)) {
        const enr = await getActiveEnrollmentForUser(user.id);
        if (!enr || !enr.class.tutorialSlugs.includes(slug))
            return c.json({ error: "forbidden" }, 403);
    }
    if (isDraftTutorial(slug) && !canTeach(user)) return c.json({ error: "not found" }, 404);

    const row = getDbTutorialBySlug(slug);
    if (!row) return c.json({ error: "not found" }, 404);
    // Exact match on the name — no path is built from it, so there is nothing to traverse.
    const asset = getDbAsset(row.id, name);
    if (!asset) return c.json({ error: "not found" }, 404);

    const etag = `"${asset.sha256}"`;
    if (c.req.header("if-none-match") === etag) return c.body(null, 304);

    // RFC 5987 encoding on the filename so a crafted name cannot inject a header.
    const encoded = encodeURIComponent(asset.name);
    return c.body(new Uint8Array(asset.data), 200, {
        "Content-Type": asset.contentType,
        "Content-Length": String(asset.size),
        "Content-Disposition": `inline; filename*=UTF-8''${encoded}`,
        // The type was sniffed from the bytes, but nosniff keeps the browser from second-guessing it, and the CSP neuters anything that is not actually an image.
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
        "Cache-Control": "private, max-age=300",
        ETag: etag,
    });
});

app.get("/api/status", async (c) => {
    if (!isAdmin(c.get("user"))) return c.json({ error: "forbidden" }, 403);
    try {
        return c.json(await getStatus());
    } catch (err) {
        logger.error({ err }, "GET /api/status FAILED");
        return c.json({ error: "failed to load status" }, 500);
    }
});

app.get("/api/events", async (c) => {
    if (!isAdmin(c.get("user"))) return c.json({ error: "forbidden" }, 403);
    try {
        return c.json({ events: await getRecentEvents(), generatedAt: Date.now() });
    } catch (err) {
        logger.error({ err }, "GET /api/events FAILED");
        return c.json({ error: "failed to load events" }, 500);
    }
});

// Restricted to demoer-labeled containers so it cannot read other host containers.
app.get("/api/containers/:id/logs", async (c) => {
    if (!isAdmin(c.get("user"))) return c.json({ error: "forbidden" }, 403);
    const id = c.req.param("id");
    const meta = await getDemoerContainerInfo(id);
    if (!meta) return c.json({ error: "not found" }, 404);
    try {
        const requested = Number(c.req.query("tail"));
        const tail = Number.isFinite(requested)
            ? Math.min(Math.max(Math.round(requested), 1), 5000)
            : 500;
        const logs = await getContainerLogs(id, tail);
        return c.json({ logs, name: meta.name, service: meta.service });
    } catch (err) {
        logger.error({ err, id }, "GET /api/containers/:id/logs FAILED");
        return c.json({ error: "failed to load logs" }, 500);
    }
});

// Admin user management is provided by the better-auth admin plugin under /api/auth/admin/* (list-users, set-role, ban-user, unban-user, impersonate, …).

app.get("/api/me", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ user: null }, 200);
    const enrollment = await getActiveEnrollmentForUser(user.id);
    return c.json({
        user: {
            id: user.id,
            name: user.name,
            role: user.role ?? "user",
            isAnonymous: user.isAnonymous ?? false,
        },
        activeClass: enrollment
            ? {
                  id: enrollment.class.id,
                  name: enrollment.class.name,
                  expiresAt: enrollment.class.expiresAt,
                  displayName: enrollment.enrollment.displayName,
              }
            : null,
        // Only so the client can hide what it should not offer; every route enforces its own rules.
        capabilities: {
            canAuthor: canTeach(user),
            canEditCompose: canTeach(user) && COMPOSE_EDITING_ENABLED,
            // Saving past a lint error is the admin-only part, not the editing.
            canOverrideComposeLint: isAdmin(user) && COMPOSE_EDITING_ENABLED,
            composeEditingEnabled: COMPOSE_EDITING_ENABLED,
            limits: LIMITS,
        },
    });
});

// Reverse proxies between the internet and this server. The Traefik setup in deploy/ is exactly one hop; set to 0 when the server is reached directly.
const TRUSTED_PROXY_HOPS = Math.max(
    0,
    Math.trunc(Number(process.env.TRUSTED_PROXY_HOPS ?? 1)) || 0,
);

// Only for a proxy on a separate, publicly addressed machine: loopback and private addresses are trusted without configuration.
const TRUSTED_PROXY_ADDRS = new Set(
    (process.env.TRUSTED_PROXY_ADDRS ?? "")
        .split(",")
        .map((addr) => addr.trim().toLowerCase())
        .filter(Boolean),
);

// Node reports an IPv4 peer on a dual-stack socket as ::ffff:127.0.0.1, so normalise before matching.
function isTrustedPeer(address: string): boolean {
    const addr = address.toLowerCase().replace(/^::ffff:/, "");
    if (TRUSTED_PROXY_ADDRS.has(addr)) return true;
    if (addr === "::1" || addr.startsWith("127.")) return true;
    if (addr.startsWith("10.") || addr.startsWith("192.168.")) return true;
    const twelve = /^172\.(\d{1,3})\./.exec(addr); // 172.16.0.0/12
    if (twelve && Number(twelve[1]) >= 16 && Number(twelve[1]) <= 31) return true;
    if (addr.startsWith("fc") || addr.startsWith("fd")) return true; // fc00::/7
    return false;
}

// Throttled: the trigger is a header an untrusted client controls.
let lastForwardedWarnAt = 0;

// X-Forwarded-For is attacker-controlled on the left, so count from the right, one entry per proxy; the leftmost entry let anyone reset their own rate-limit bucket. Read the header only when the peer is a trusted proxy, or a directly exposed server counts into a header the caller wrote.
function clientKey(c: Context): string {
    const socketAddress = getConnInfo(c).remote.address ?? "unknown";
    if (TRUSTED_PROXY_HOPS === 0) return socketAddress;

    if (!isTrustedPeer(socketAddress)) {
        if (c.req.header("x-forwarded-for") && Date.now() - lastForwardedWarnAt > 60_000) {
            lastForwardedWarnAt = Date.now();
            logger.warn(
                { peer: socketAddress },
                "ignoring X-Forwarded-For from an untrusted peer — set TRUSTED_PROXY_HOPS=0 if nothing proxies to this server, or add the proxy to TRUSTED_PROXY_ADDRS",
            );
        }
        return socketAddress;
    }

    const hops =
        c.req
            .header("x-forwarded-for")
            ?.split(",")
            .map((hop) => hop.trim())
            .filter(Boolean) ?? [];
    // Fewer entries than proxies means the header did not come from our own chain, so none of it is trustworthy.
    return hops[hops.length - TRUSTED_PROXY_HOPS] ?? socketAddress;
}

// Joining is unauthenticated and the invite code is short — rate-limit it so codes can't be brute-forced.
const joinRateLimiter = createRateLimiter({ windowMs: 60_000, max: 15 });

// Keyed on the user id, not the address: the route is authenticated, and an account is harder to rotate than an IP.
const launchRateLimiter = createRateLimiter({ windowMs: 60_000, max: 10 });

// Each session is a running set of containers, so without a cap one account can occupy the host.
const MAX_SESSIONS_PER_USER = Math.max(
    1,
    Math.trunc(Number(process.env.MAX_SESSIONS_PER_USER)) || 5,
);

app.post("/api/classes/join", async (c) => {
    if (!joinRateLimiter(clientKey(c))) {
        return c.json({ error: "Too many attempts — try again shortly" }, 429);
    }
    const body = (await c.req.json().catch(() => ({}))) as { code?: string };
    const result = await joinClass(String(body.code ?? ""), c.req.raw.headers);
    if (result.setCookie) c.header("Set-Cookie", result.setCookie);
    return c.json(result.body, result.status);
});

app.post("/api/classes", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    const body = (await c.req.json().catch(() => ({}))) as {
        name?: string;
        tutorialSlugs?: string[];
        durationMinutes?: number;
    };
    if (!Array.isArray(body.tutorialSlugs) || body.tutorialSlugs.length === 0) {
        return c.json({ error: "Select at least one tutorial" }, 400);
    }
    try {
        const created = await createClass({
            teacherId: user!.id,
            name: String(body.name ?? "").trim(),
            tutorialSlugs: body.tutorialSlugs,
            durationMinutes: Number(body.durationMinutes) || 180,
        });
        return c.json(created);
    } catch (err) {
        sessionLog.error({ err }, "POST /api/classes failed");
        return c.json(
            {
                error:
                    err instanceof Error
                        ? err.message
                        : "failed to create class",
            },
            400,
        );
    }
});

app.get("/api/classes", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    return c.json(await listClassesForTeacher(user!.id, isAdmin(user)));
});

app.get("/api/classes/:id", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    const detail = await getClassDetail(c.req.param("id"), user!.id, isAdmin(user));
    if (!detail) return c.json({ error: "not found" }, 404);
    return c.json(detail);
});

app.post("/api/classes/:id/end", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    const cls = await getOwnedClass(c.req.param("id"), user!.id, isAdmin(user));
    if (!cls) return c.json({ error: "not found" }, 404);
    await endClass(cls.id);
    return c.json({ ok: true });
});

app.post("/api/classes/:id/extend", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    const cls = await getOwnedClass(c.req.param("id"), user!.id, isAdmin(user));
    if (!cls) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const minutes = Number((body as { minutes?: unknown }).minutes);
    if (!Number.isFinite(minutes) || minutes <= 0)
        return c.json({ error: "minutes must be a positive number" }, 400);
    const result = await extendClass(cls.id, minutes);
    if (!result) return c.json({ error: "class is not active" }, 409);
    return c.json({
        ok: true,
        expiresAt: result.class.expiresAt,
        clamped: result.clamped,
        maxDurationMinutes: result.maxDurationMinutes,
    });
});

// Only gates the invite code; enrolled students are unaffected.
app.post("/api/classes/:id/join-open", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    const cls = await getOwnedClass(c.req.param("id"), user!.id, isAdmin(user));
    if (!cls) return c.json({ error: "not found" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { open?: unknown };
    if (typeof body.open !== "boolean") {
        return c.json({ error: "open must be a boolean" }, 400);
    }
    await setClassJoinOpen(cls.id, body.open);
    return c.json({ ok: true, joinOpen: body.open });
});

app.post("/api/classes/:id/delete", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    const cls = await getOwnedClass(c.req.param("id"), user!.id, isAdmin(user));
    if (!cls) return c.json({ error: "not found" }, 404);
    await deleteClass(cls.id);
    return c.json({ ok: true });
});

// Registered before "/:id" so the literal path wins.
app.get("/api/sessions/mine", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const mine = await getSessionsForUser(user.id);
    const response: MineSessionResponse[] = mine.map((s) => ({
        id: s.id,
        slug: s.slug,
        status: s.status,
        exposedPorts: s.exposedPorts,
        proxyConfig: buildProxyConfig(s.id),
    }));
    return c.json(response);
});

// Also sends a periodic ping to keep the stream alive through proxies. Registered before "/:id" so the literal path wins.
app.get("/api/sessions/events", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const userId = user.id;

    return streamSSE(c, async (stream) => {
        const latch = createWakeLatch();
        let changed = false;
        const termChanged = new Set<string>();
        const unsubscribe = subscribeSessionEvents((uid) => {
            if (uid !== userId) return;
            changed = true;
            latch.signal();
        });
        // Terminal events carry only a sessionId, so resolve the owner here — terminals.ts can't import sessions.ts without an import cycle.
        const unsubscribeTerminals = subscribeTerminalEvents((sessionId) => {
            if (getSessionOwner(sessionId) !== userId) return;
            termChanged.add(sessionId);
            latch.signal();
        });
        const unsubscribeAll = () => {
            unsubscribe();
            unsubscribeTerminals();
        };
        stream.onAbort(() => {
            unsubscribeAll();
            latch.signal();
        });

        // Prompt an initial load so the client is in sync on connect.
        await stream.writeSSE({ event: "sessions", data: "init" });

        try {
            while (!stream.aborted) {
                // Flush a change first (covers events that arrived while we were writing rather than waiting).
                if (changed) {
                    changed = false;
                    await stream.writeSSE({
                        event: "sessions",
                        data: "changed",
                    });
                    continue;
                }
                if (termChanged.size > 0) {
                    const ids = [...termChanged];
                    termChanged.clear();
                    for (const id of ids) {
                        await stream.writeSSE({
                            event: "terminals",
                            data: id,
                        });
                    }
                    continue;
                }
                await latch.wait(SSE_HEARTBEAT_MS);
                if (stream.aborted) break;
                if (!changed && termChanged.size === 0)
                    await stream.writeSSE({ event: "ping", data: "" });
            }
        } finally {
            unsubscribeAll();
        }
    });
});

// The client opens this stream with a launchId it generated, then POSTs /api/sessions with the same id. Registered before "/:id" so the literal path wins.
app.get("/api/sessions/launch/:launchId/events", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const launchId = c.req.param("launchId");

    return streamSSE(c, async (stream) => {
        const latch = createWakeLatch();
        let queue: LaunchEvent[] = [];
        const unsubscribe = subscribeLaunch(launchId, (ev) => {
            queue.push(ev);
            latch.signal();
        });
        stream.onAbort(() => {
            unsubscribe();
            latch.signal();
        });

        const isTerminal = (ev: LaunchEvent) =>
            ev.kind === "progress" &&
            (ev.phase === "ready" || ev.phase === "error");

        try {
            while (!stream.aborted) {
                if (queue.length) {
                    const batch = queue;
                    queue = [];
                    for (const ev of batch) {
                        await stream.writeSSE({
                            event: ev.kind,
                            data: JSON.stringify(ev),
                        });
                    }
                    if (batch.some(isTerminal)) break;
                    continue;
                }
                await latch.wait(SSE_HEARTBEAT_MS);
                if (stream.aborted) break;
                if (!queue.length)
                    await stream.writeSSE({ event: "ping", data: "" });
            }
        } finally {
            unsubscribe();
        }
    });
});

// Access: the owner, any admin, or a teacher for sessions in a class they run. The class scope matters: a bare canTeach() check let any teacher reset or delete any session on the host.
async function checkSessionAccess(
    user: AuthUser,
    sessionId: string,
): Promise<{ error: string; status: 403 | 404 } | null> {
    const session = getSession(sessionId);
    if (!session) return { error: "not found", status: 404 };
    if (getSessionOwner(sessionId) === user.id) return null;
    if (isAdmin(user)) return null;
    if (
        user.role === "teacher" &&
        session.classId &&
        (await teacherOwnsClass(session.classId, user.id))
    ) {
        return null;
    }
    return { error: "forbidden", status: 403 };
}

app.get("/api/sessions/:id", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id");
    const denied = await checkSessionAccess(user, id);
    if (denied) return c.json({ error: denied.error }, denied.status);
    const session = getSession(id)!;
    const response: SessionInfoResponse = {
        services: session.serviceNames,
        primary: session.primaryService,
        exposedPorts: session.exposedPorts,
        proxyConfig: buildProxyConfig(id),
        status: getSessionStatus(id) ?? "running",
    };
    return c.json(response);
});

// Polled by the tutorial page, so it must stay cheap: one listContainers call, no inspect, no stats.
app.get("/api/sessions/:id/containers", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id");
    const denied = await checkSessionAccess(user, id);
    if (denied) return c.json({ error: denied.error }, denied.status);
    try {
        const states = await getSessionContainerStates(id);
        const response: SessionContainersResponse = {
            health: summariseHealth(states),
            containers: states.map(({ service, state, status }) => ({
                service,
                state,
                status,
            })),
        };
        return c.json(response);
    } catch (err) {
        // Docker being unreachable should not break the learner's page; the indicator shows "unknown".
        sessionLog.error({ err, id }, "GET /api/sessions/:id/containers FAILED");
        const response: SessionContainersResponse = {
            health: "unknown",
            containers: [],
        };
        return c.json(response);
    }
});

app.post("/api/sessions/:id/reset", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id");
    const denied = await checkSessionAccess(user, id);
    if (denied) return c.json({ error: denied.error }, denied.status);
    try {
        const ok = await resetSession(id);
        if (!ok) return c.json({ error: "Session not found" }, 404);
        const session = getSession(id);
        const response: SessionResponse = {
            sessionId: id,
            services: session?.serviceNames ?? [],
            primary: session?.primaryService ?? "",
            exposedPorts: session?.exposedPorts ?? [],
            proxyConfig: buildProxyConfig(id),
            status: getSessionStatus(id) ?? "running",
        };
        return c.json(response);
    } catch (err) {
        sessionLog.error({ err, id }, "POST /api/sessions/:id/reset FAILED");
        return c.json({ error: "failed to reset session" }, 500);
    }
});

// Execs outlive the WebSocket, so a reloading client uses this to rebuild its tabs and reattach.
app.get("/api/sessions/:id/terminals", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id");
    const denied = await checkSessionAccess(user, id);
    if (denied) return c.json({ error: denied.error }, denied.status);
    return c.json({ terminals: listTerminals(id) });
});

// An explicit close, because a detach alone cannot tell a closed tab from navigating away.
app.post("/api/sessions/:id/terminals/:termId/close", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id");
    const denied = await checkSessionAccess(user, id);
    if (denied) return c.json({ error: denied.error }, denied.status);
    killTerminal(id, c.req.param("termId"));
    return c.json({ ok: true });
});

app.post("/api/sessions/:id/delete", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id");
    // A session can be missing from the in-memory map (after a failed rehydrate) yet still exist, so authorize against the persisted row with the same rule as checkSessionAccess.
    if (getSession(id)) {
        const denied = await checkSessionAccess(user, id);
        if (denied) return c.json({ error: denied.error }, denied.status);
    } else if (!isAdmin(user)) {
        const row = await getPersistedSessionOwnership(id);
        const allowed =
            row?.userId === user.id ||
            (user.role === "teacher" &&
                !!row?.classId &&
                (await teacherOwnsClass(row.classId, user.id)));
        if (!allowed) return c.json({ error: "forbidden" }, 403);
    }
    try {
        await deleteSession(id);
        return c.json({ ok: true });
    } catch (err) {
        sessionLog.error({ err, id }, "POST /api/sessions/:id/delete FAILED");
        return c.json({ error: "failed to delete session" }, 500);
    }
});

app.post("/api/sessions/:id/page", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id");
    const denied = await checkSessionAccess(user, id);
    if (denied) return c.json({ error: denied.error }, denied.status);
    const body = (await c.req.json().catch(() => ({}))) as { page?: unknown };
    const page = Number(body.page);
    if (!Number.isInteger(page) || page < 1) {
        return c.json({ error: "page must be a positive integer" }, 400);
    }
    await setSessionPage(id, page);
    return c.json({ ok: true });
});

// Called by a student just before sign-out, after which their anonymous account is unreachable.
app.post("/api/sessions/mine/teardown", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    if (!isStudent(user)) return c.json({ ok: true, skipped: true });
    await teardownSessionsForUser(user.id).catch((err) =>
        sessionLog.error({ err, userId: user.id }, "student teardown failed"),
    );
    return c.json({ ok: true });
});

// Publishes to the client's launchId channel and, once it exists, the sessionId channel, whose replay lets a returning client pick the stream back up. Identical coarse messages are deduped.
interface LaunchEmitter {
    addChannel(id: string): void;
    emit(ev: LaunchEvent): void;
}

function createLaunchEmitter(launchId: string | undefined): LaunchEmitter {
    const channelIds = new Set<string>();
    if (launchId) channelIds.add(launchId);
    let lastMessage = "";
    return {
        addChannel(id) {
            channelIds.add(id);
        },
        emit(ev) {
            if (channelIds.size === 0) return;
            if (ev.kind === "progress") {
                if (ev.message === lastMessage) return;
                lastMessage = ev.message;
            }
            for (const id of channelIds) publishLaunch(id, ev);
        },
    };
}

// Returns the caller's existing session for this tutorial instead of starting duplicate containers.
async function resumeExistingSession(
    userId: string,
    slug: string,
    progress: LaunchEmitter,
): Promise<SessionResponse | null> {
    const existing = await findUserSessionForSlug(userId, slug);
    if (!existing) return null;

    sessionLog.info(
        { sessionId: existing.id, slug, status: existing.status },
        "resuming existing session",
    );
    // A still-"creating" hit means another launch is in flight; the client follows its sessionId stream.
    if (existing.status === "running") {
        progress.emit({
            kind: "progress",
            phase: "ready",
            message: "Session ready",
        });
    }
    return {
        sessionId: existing.id,
        services: existing.serviceNames,
        primary: existing.primaryService,
        exposedPorts: existing.exposedPorts,
        proxyConfig: buildProxyConfig(existing.id),
        status: existing.status,
    };
}

// Returns null when the slug has no launchable tutorial.
async function startNewSession(
    userId: string,
    slug: string,
    ownerClassId: string | undefined,
    progress: LaunchEmitter,
): Promise<SessionResponse | null> {
    const info = getSessionInfo(slug);
    if (!info) return null;

    const sessionId = crypto.randomUUID();
    sessionLog.info({ sessionId, slug }, "creating session");

    // Persisted as "creating" first so the sidebar shows it while images pull.
    await createPendingSession(sessionId, {
        composePath: info.composePath,
        slug,
        shells: info.shells,
        users: info.users,
        workdirs: info.workdirs,
        primaryService: info.primary,
        serviceNames: info.serviceNames,
        containers: new Map(),
        portCache: new Map(),
        protocolCache: new Map(),
        exposedPorts: [],
        userId,
        classId: ownerClassId,
    });
    progress.addChannel(sessionId);
    progress.emit({
        kind: "progress",
        phase: "pulling",
        message: "Preparing session…",
    });

    try {
        await composeUp(sessionId, info.composePath, slug, (line) => {
            progress.emit({ kind: "output", line });
            const ev = parseComposeLine(line);
            if (ev) progress.emit(ev);
        });
    } catch (composeErr) {
        // Drop the half-created "creating" row so it doesn't linger in the sidebar.
        await deleteSession(sessionId).catch(() => {
            /* best-effort cleanup */
        });
        throw composeErr;
    }
    sessionLog.info({ sessionId }, "containers started");

    const containers = await getSessionContainers(sessionId);
    if (containers.size === 0) {
        sessionLog.warn({ sessionId }, "no containers found after composeUp");
    }

    const exposedPorts = await discoverExposedPorts(containers);
    sessionLog.debug({ sessionId, exposedPorts }, "discovered exposed ports");

    await markSessionRunning(sessionId, containers, exposedPorts);

    if (ownerClassId) {
        await recordTutorialStart({
            classId: ownerClassId,
            userId,
            slug,
            liveSessionId: sessionId,
        });
    }

    sessionLog.info(
        {
            sessionId,
            services: info.serviceNames.length,
            exposedPorts: exposedPorts.length,
        },
        "session ready",
    );
    progress.emit({ kind: "progress", phase: "ready", message: "Session ready" });

    return {
        sessionId,
        services: info.serviceNames,
        primary: info.primary,
        exposedPorts,
        proxyConfig: buildProxyConfig(sessionId),
        status: "running",
    };
}

app.post("/api/sessions", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    if (!launchRateLimiter(user.id)) {
        return c.json({ error: "Too many launches — try again shortly" }, 429);
    }

    // Optional: the browser opens an SSE on this id first, then POSTs here.
    const body = (await c.req.json().catch(() => null)) as {
        slug?: string;
        launchId?: string;
    } | null;
    if (!body?.slug) return c.json({ error: "slug is required" }, 400);
    const { slug, launchId } = body;

    sessionLog.info({ slug, userId: user.id, launchId }, "POST /api/sessions");

    // Staff can launch a draft: that is how they test one before publishing.
    if (isDraftTutorial(slug) && !canTeach(user)) {
        return c.json({ error: "Tutorial not available" }, 403);
    }

    // Class students may only launch tutorials in their active class (and the launch is tracked). Registered users/teachers/admins can launch anything.
    let ownerClassId: string | undefined;
    if (isStudent(user)) {
        const enr = await getActiveEnrollmentForUser(user.id);
        if (!enr || !enr.class.tutorialSlugs.includes(slug)) {
            return c.json({ error: "Tutorial not available in your class" }, 403);
        }
        ownerClassId = enr.class.id;
    }

    const progress = createLaunchEmitter(launchId);
    try {
        const resumed = await resumeExistingSession(user.id, slug, progress);
        if (resumed) return c.json(resumed);

        // The quota applies only to new containers. Resuming is exempt: blocking it would strand a user at their limit.
        const mine = await getSessionsForUser(user.id);
        if (mine.length >= MAX_SESSIONS_PER_USER) {
            sessionLog.warn(
                { userId: user.id, open: mine.length, limit: MAX_SESSIONS_PER_USER },
                "session quota reached",
            );
            return c.json(
                {
                    error: `You have ${mine.length} tutorials open (limit ${MAX_SESSIONS_PER_USER}). Stop one before starting another.`,
                },
                429,
            );
        }

        const created = await startNewSession(
            user.id,
            slug,
            ownerClassId,
            progress,
        );
        if (!created) {
            return c.json({ error: `Tutorial "${slug}" not found` }, 404);
        }
        return c.json(created);
    } catch (err) {
        sessionLog.error({ err, launchId }, "POST /api/sessions FAILED");
        progress.emit({
            kind: "progress",
            phase: "error",
            message: "Failed to start session",
        });
        return c.json({ error: "failed to start session" }, 500);
    }
});

// CORS does not apply to WebSockets and browsers send cookies on cross-site handshakes, so vet Origin here. No Origin means a non-browser client, which goes on to the cookie check.
function isAllowedWsOrigin(
    origin: string | undefined,
    requestHost: string | undefined,
): boolean {
    if (!origin) return true;
    try {
        if (requestHost && new URL(origin).host === requestHost) return true;
    } catch {
        return false;
    }
    return isAllowedOrigin(origin);
}

app.get(
    "/ws/session",
    async (c, next) => {
        const sessionId = c.req.query("id");
        const service = c.req.query("service");
        wsLog.info({ sessionId, service }, "WebSocket upgrade request");
        if (!sessionId) return c.text("Missing session ID", 400);

        if (!isAllowedWsOrigin(c.req.header("origin"), c.req.header("host"))) {
            wsLog.warn(
                { sessionId, origin: c.req.header("origin") },
                "terminal WS origin rejected",
            );
            return c.text("Forbidden", 403);
        }

        const authed = await auth.api
            .getSession({ headers: c.req.raw.headers })
            .catch(() => null);
        if (!authed?.user) return c.text("Unauthorized", 401);
        const owner = getSessionOwner(sessionId);
        if (owner && owner !== authed.user.id) {
            wsLog.warn(
                { sessionId, owner, caller: authed.user.id },
                "terminal ownership mismatch",
            );
            return c.text("Forbidden", 403);
        }

        const session = await acquireSession(sessionId);
        wsLog.debug(
            { sessionId, result: session ? "acquired" : "not found" },
            "acquireSession",
        );
        if (!session) return c.text("Invalid or expired session", 403);

        wsLog.debug(
            {
                primaryService: session.primaryService,
                serviceNames: session.serviceNames,
                data: session.containers,
            },
            "session resolved",
        );
        c.set("pending", session);
        return next();
    },
    upgradeWebSocket((c) => {
        const session = c.get("pending");
        const sessionId = c.req.query("id")!;
        const target = resolveTerminalTarget(session, c.req.query("service"));
        // Base tabs fall back to the service name so they reattach across reloads; extra shells supply a uuid.
        const termId = c.req.query("term") || target.service;
        let term: LiveTerminal | null = null;

        wsLog.debug(
            {
                service: target.service,
                termId,
                targetContainerId: target.containerId?.slice(0, 12),
                targetShell: target.shell,
                targetUser: target.user || "(default)",
                targetWorkdir: target.workdir || "(default)",
            },
            "target resolved",
        );

        return {
            async onOpen(_event, ws) {
                if (!target.containerId) {
                    wsLog.error("No container ID found for service");
                    // 1000: nothing to attach to, so retrying can't help.
                    ws.close(1000, "no container");
                    return;
                }
                // A container whose entrypoint died still has an id, so the attach would fail with 1011 and the client would retry for a minute with no explanation. WS_CONTAINER_DEAD is terminal and carries the reason.
                if (!(await isContainerRunning(target.containerId))) {
                    wsLog.warn(
                        { service: target.service, sessionId },
                        "terminal target is not running",
                    );
                    ws.close(
                        WS_CONTAINER_DEAD,
                        `The "${target.service}" container is not running.`,
                    );
                    return;
                }
                try {
                    term = await getOrCreateTerminal({
                        sessionId,
                        termId,
                        service: target.service,
                        containerId: target.containerId,
                        shell: target.shell,
                        user: target.user,
                        workdir: target.workdir,
                    });
                    attachClient(term, ws);
                } catch (err) {
                    wsLog.error({ err, termId }, "Failed to attach terminal");
                    // 1011, not 1000: a docker hiccup is transient, and the client only stops retrying on 1000.
                    ws.close(1011, "attach failed");
                }
            },
            onMessage(event) {
                if (!term) return;
                if (typeof event.data === "string") {
                    if (handleResizeMessage(term.execId, event.data)) return;
                    writeInput(term, event.data);
                } else {
                    writeInput(term, Buffer.from(event.data as ArrayBuffer));
                }
            },
            onClose(_event, ws) {
                // Detach only — the exec deliberately outlives this socket so a reconnect or reload resumes the same shell.
                if (term) detachClient(term, ws);
                releaseSession(sessionId);
            },
        };
    }),
);

// Targets a container by id and does not touch session lifecycle: a debug shell, not a tutorial terminal.
app.get(
    "/ws/container-exec",
    async (c, next) => {
        const containerId = c.req.query("container");
        if (!containerId) return c.text("Missing container", 400);
        if (!isAllowedWsOrigin(c.req.header("origin"), c.req.header("host"))) {
            wsLog.warn(
                { containerId, origin: c.req.header("origin") },
                "container exec WS origin rejected",
            );
            return c.text("Forbidden", 403);
        }
        const authed = await auth.api
            .getSession({ headers: c.req.raw.headers })
            .catch(() => null);
        if (!isAdmin(authed?.user)) return c.text("Unauthorized", 401);
        const meta = await getDemoerContainerInfo(containerId);
        if (!meta) return c.text("Not found", 404);
        return next();
    },
    upgradeWebSocket((c) => {
        const containerId = c.req.query("container")!;
        let handle: { execId: string; socket: Duplex } | null = null;

        return {
            async onOpen(_event, ws) {
                try {
                    handle = await execSession(containerId, "sh");
                    handle.socket.on("data", (chunk: Buffer) => {
                        if (ws.readyState === WS_OPEN)
                            ws.send(new Uint8Array(chunk));
                    });
                    handle.socket.on("end", () => ws.close());
                    handle.socket.on("error", (err: Error) => {
                        wsLog.error({ err }, "container exec stream error");
                        ws.close();
                    });
                } catch (err) {
                    wsLog.error({ err, containerId }, "Failed to exec in container");
                    ws.close();
                }
            },
            onMessage(event) {
                if (!handle) return;
                if (typeof event.data === "string") {
                    if (handleResizeMessage(handle.execId, event.data)) return;
                    handle.socket.write(event.data);
                } else {
                    handle.socket.write(Buffer.from(event.data as ArrayBuffer));
                }
            },
            onClose() {
                if (handle) handle.socket.end();
            },
        };
    }),
);

function resolveTerminalTarget(
    session: PendingSession,
    requestedService: string | undefined,
): { service: string; containerId: string | undefined; shell: string; user: string; workdir: string } {
    // Services with demoer.exec=false are absent from shells, so a hand-crafted request for one falls back to the primary.
    const service =
        requestedService && session.shells.has(requestedService)
            ? requestedService
            : session.primaryService;
    return {
        service,
        containerId: session.containers.get(service),
        shell: session.shells.get(service) || "/bin/sh",
        user: session.users.get(service) || "",
        workdir: session.workdirs.get(service) || "",
    };
}

// Returns true for any resize message, valid or not, so it is never forwarded to the shell.
function handleResizeMessage(execId: string, data: string): boolean {
    let msg: unknown;
    try {
        msg = JSON.parse(data);
    } catch {
        return false; // not JSON — raw terminal input
    }
    if (typeof msg !== "object" || msg === null) return false;
    const { type, cols, rows } = msg as {
        type?: unknown;
        cols?: unknown;
        rows?: unknown;
    };
    if (type !== "resize") return false;
    const isDim = (n: unknown): n is number =>
        typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 10_000;
    if (isDim(cols) && isDim(rows)) {
        resizeExec(execId, cols, rows).catch((err) =>
            wsLog.debug({ err, execId }, "resize failed"),
        );
    }
    return true;
}

// This module is backend/index.ts or the bundle at backend/dist/index.js, so frontend/dist is one or two levels up.
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIST = process.env.FRONTEND_DIST
    ? resolve(process.env.FRONTEND_DIST)
    : ([
          resolve(MODULE_DIR, "../frontend/dist"),
          resolve(MODULE_DIR, "../../frontend/dist"),
      ].find((dir) => existsSync(dir)) ?? resolve(MODULE_DIR, "../frontend/dist"));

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

function startServer() {
    const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
        logger.info({ port: info.port, address: info.address }, "Backend running");
    });

    void sweepExpiredClasses().catch((err) =>
        logger.error({ err }, "initial class sweep failed"),
    );
    const classSweepTimer = setInterval(
        sweepExpiredClasses,
        CLASS_SWEEP_INTERVAL_MS,
    );

    const idleSweepTimer = setInterval(() => {
        idleSweep().catch((err) => logger.error({ err }, "idle sweep failed"));
    }, IDLE_SWEEP_INTERVAL_MS);

    const presenceSweepTimer = startPresenceSweeper();

    // Heartbeat: a dead but undetected client would hold the session's refCount above zero forever, and TCP alone can take hours to notice.
    const WS_HEARTBEAT_MS = 30_000;
    const alive = new WeakSet<import("ws").WebSocket>();
    wss.on("connection", (socket) => {
        alive.add(socket);
        socket.on("pong", () => alive.add(socket));
    });
    const wsHeartbeatTimer = setInterval(() => {
        for (const socket of wss.clients) {
            if (!alive.has(socket)) {
                wsLog.debug("terminating unresponsive websocket");
                socket.terminate();
                continue;
            }
            alive.delete(socket);
            socket.ping();
        }
    }, WS_HEARTBEAT_MS);

    // Unified upgrade handler: proxy WS first, then hono-ws for terminal routes
    server.on("upgrade", async (request, socket, head) => {
        if (PROXY_HOST_ENABLED) {
            const handled = await handleHostProxyUpgrade(request, socket, head);
            if (handled) return;
        }

        // Replicates hono-ws's injectWebSocket logic.
        const url = new URL(request.url ?? "/", "http://localhost");
        const headers = new Headers();
        for (const key in request.headers) {
            const value = request.headers[key];
            if (!value) continue;
            headers.append(key, Array.isArray(value) ? value[0] : value);
        }

        const env: Record<string | symbol, unknown> = {
            incoming: request,
            outgoing: undefined,
        };
        const response = await app.request(url, { headers }, env);

        // Check if upgradeWebSocket() claimed this connection via its symbol
        const connectionSymbol = Object.getOwnPropertySymbols(env).find(
            (s) => s.description === "CONNECTION_SYMBOL_KEY",
        );
        const hasConnection = connectionSymbol && env[connectionSymbol];

        if (!hasConnection) {
            socket.end(
                `HTTP/1.1 ${response.status} ${STATUS_CODES[response.status] ?? ""}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
            );
            return;
        }

        wss.handleUpgrade(request, socket, head, (ws) => {
            wss.emit("connection", ws, request);
        });
    });

    // Graceful shutdown so tsx watch doesn't have to force-kill.
    let shuttingDown = false;
    function shutdown() {
        if (shuttingDown) return; // ignore a second signal while already winding down
        shuttingDown = true;
        logger.info("Shutting down...");
        clearInterval(classSweepTimer);
        clearInterval(idleSweepTimer);
        clearInterval(presenceSweepTimer);
        clearInterval(wsHeartbeatTimer);

        // wss.close() only stops new connections; existing ones would keep the process alive.
        for (const client of wss.clients) client.terminate();
        wss.close();

        // SSE streams and keep-alive sockets never close on their own, so force them after server.close().
        server.close(() => {
            logger.info("Shutdown complete");
            process.exit(0);
        });
        // closeAllConnections exists on http.Server at runtime; ServerType is a http/http2 union so TS can't see it on every member.
        (server as { closeAllConnections?: () => void }).closeAllConnections?.();

        // Hard cap: if some handle still won't release, don't hang forever.
        setTimeout(() => {
            logger.warn("Forcing shutdown after timeout");
            process.exit(1);
        }, 5000).unref();
    }
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
}

function runMigrations(): void {
    const migrationsFolder = process.env.MIGRATIONS_DIR || "./db/migrations";
    migrate(db, { migrationsFolder });
    logger.info({ migrationsFolder }, "migrations applied");
}

// A separate command, not part of `migrate`: migrate runs on every start, where walking a large content tree and overwriting in-app edits would be surprises.
function runImportContent(argv: string[]): number {
    let opts;
    try {
        opts = parseImportArgs(argv);
    } catch (err) {
        console.error(`${(err as Error).message}

Usage: demoer import-content [--slug <slug>] [--dry-run] [--overwrite] [--publish]`);
        return 2;
    }
    const results = importContent(opts);
    console.log(formatImportResults(results, opts));
    return results.some((r) => r.action === "failed") ? 1 : 0;
}

function warnAboutUnimportedContent(): void {
    try {
        const slugs = listUnimportedSlugs();
        if (slugs.length === 0) return;
        logger.info(
            { slugs, count: slugs.length },
            `${slugs.length} tutorial(s) on disk are not in the database — run 'demoer import-content' to edit them in the browser`,
        );
    } catch (err) {
        logger.warn({ err }, "could not scan the content directory");
    }
}

async function main(): Promise<void> {
    if (process.argv[2] === "migrate") {
        runMigrations();
        return;
    }

    if (process.argv[2] === "import-content") {
        process.exitCode = runImportContent(process.argv.slice(3));
        return;
    }

    if (process.argv[2] === "create-admin") {
        process.exitCode = await runCreateAdmin(process.argv.slice(3));
        return;
    }
    if (process.argv[2] === "reset-link") {
        process.exitCode = await runResetLink(process.argv.slice(3));
        return;
    }

    // Never overwrites: in-app edits outrank what is on disk.
    if (process.env.DEMOER_AUTO_IMPORT_CONTENT === "true") {
        const results = importContent({});
        const n = results.filter((r) => r.action === "imported").length;
        if (n > 0) logger.info({ count: n }, "auto-imported tutorials from the content directory");
    }

    warnAboutUnimportedContent();

    // Before serving, so the first requests do not race an unpopulated session map.
    await rehydrateSessions().catch((err) =>
        logger.error({ err }, "session rehydrate failed"),
    );
    await closeStaleOpenTutorialSessions().catch((err) =>
        logger.error({ err }, "startup tutorial reconcile failed"),
    );

    startServer();

    // After startServer(), so the link it logs already works.
    await bootstrapAdmin().catch((err) =>
        logger.error({ err }, "admin bootstrap failed"),
    );
}

main().catch((err) => {
    logger.error({ err }, "fatal startup error");
    process.exit(1);
});
