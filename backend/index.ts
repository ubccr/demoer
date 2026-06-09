import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { serve } from "@hono/node-server";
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
    getContainerPublishedPorts,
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
    rehydrateSessions,
    idleSweep,
    findUserSessionForSlug,
    getSessionsForUser,
    teardownSessionsForUser,
    subscribeSessionEvents,
    sessionShortId,
    getSessionOwner,
} from "./sessions.js";
import type {
    PendingSession,
    ExposedPort,
    ProxyConfig,
    SessionResponse,
    SessionInfoResponse,
    MineSessionResponse,
} from "./types.js";
import { listTutorials, getTutorial, getSessionInfo } from "./tutorials.js";
import { getStatus } from "./status.js";
import { auth, canTeach, isStudent } from "./auth.js";
import type { AuthUser, AuthSession } from "./auth.js";
import {
    createClass,
    listClassesForTeacher,
    getClassDetail,
    getOwnedClass,
    joinClass,
    endClass,
    deleteClass,
    getActiveEnrollmentForUser,
    findExpiredActiveClasses,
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
import {
    hostProxyMiddleware,
    handleHostProxyUpgrade,
    PROXY_HOST_ENABLED,
    PROXY_HOST_DOMAIN,
} from "./proxy.js";

// Rehydrate durable sessions from the DB and reconcile against Docker (rebuild
// in-memory runtimes, keep paused/stopped containers, reap true orphans).
await rehydrateSessions().catch((err) =>
    logger.error({ err }, "session rehydrate failed"),
);
// Close tutorial-history rows whose live session didn't survive the restart.
await closeStaleOpenTutorialSessions().catch((err) =>
    logger.error({ err }, "startup tutorial reconcile failed"),
);

const CLASS_SWEEP_INTERVAL_MS = 30_000;
const IDLE_SWEEP_INTERVAL_MS = 60_000;

// End classes whose expiry has passed: revoke student sessions + tear down containers.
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
const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:3000";

const WS_OPEN = 1;

function buildProxyConfig(sessionId: string): ProxyConfig {
    return {
        hostEnabled: PROXY_HOST_ENABLED,
        hostDomain: PROXY_HOST_DOMAIN,
        backendPort: port,
        shortSessionId: sessionShortId(sessionId),
    };
}

type AppVariables = {
    pending: PendingSession;
    user: AuthUser | null;
    authSession: AuthSession | null;
};
const app = new Hono<{ Variables: AppVariables }>();
const { wss, upgradeWebSocket } = createNodeWebSocket({ app });

// Host-based proxy middleware (must be before other routes)
if (PROXY_HOST_ENABLED) {
    app.use("*", hostProxyMiddleware);
}

// CORS middleware
app.use(
    "/api/*",
    cors({
        origin: (origin) => {
            if (origin) {
                if (
                    PROXY_HOST_ENABLED &&
                    origin.endsWith(`.${PROXY_HOST_DOMAIN}`)
                )
                    return origin;
                return origin;
            }
            return FRONTEND_URL;
        },
        allowMethods: ["GET", "POST", "OPTIONS"],
        allowHeaders: ["Content-Type", "Authorization", "Cookie"],
        credentials: true,
    }),
);

// --- better-auth ---
// Mount the auth handler (sign-up/in/out, session, anonymous, ...).
app.on(["POST", "GET"], "/api/auth/*", (c) => auth.handler(c.req.raw));

// Load the current session into context for every API route.
app.use("/api/*", async (c, next) => {
    const session = await auth.api
        .getSession({ headers: c.req.raw.headers })
        .catch(() => null);
    c.set("user", session?.user ?? null);
    c.set("authSession", session?.session ?? null);
    await next();
});

// --- Tutorial routes (read-only from filesystem, scoped by class) ---

app.get("/api/tutorials", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const all = listTutorials();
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
    const tutorial = getTutorial(slug);
    if (!tutorial) return c.json(null, 404);
    return c.json(tutorial);
});

// --- Status route (machine resources — teachers/admins only) ---

app.get("/api/status", async (c) => {
    if (!canTeach(c.get("user"))) return c.json({ error: "forbidden" }, 403);
    try {
        return c.json(await getStatus());
    } catch (err) {
        logger.error({ err }, "GET /api/status FAILED");
        return c.json({ error: "failed to load status" }, 500);
    }
});

// Admin user management is provided by the better-auth admin plugin under
// /api/auth/admin/* (list-users, set-role, ban-user, unban-user, impersonate, …).

// --- Current-user info ---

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
    });
});

// --- Class routes ---

// Public: join a class with an invite code (mints/resumes a student session).
app.post("/api/classes/join", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { code?: string };
    const result = await joinClass(String(body.code ?? ""), c.req.raw.headers);
    if (result.setCookie) c.header("Set-Cookie", result.setCookie);
    return c.json(result.body, result.status);
});

// Teacher: create a class.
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

// Teacher: list own classes (active + ended).
app.get("/api/classes", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    return c.json(await listClassesForTeacher(user!.id));
});

// Teacher: class detail + student roster/activity.
app.get("/api/classes/:id", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    const detail = await getClassDetail(c.req.param("id"), user!.id);
    if (!detail) return c.json({ error: "not found" }, 404);
    return c.json(detail);
});

// Teacher: end a class early.
app.post("/api/classes/:id/end", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    const cls = await getOwnedClass(c.req.param("id"), user!.id);
    if (!cls) return c.json({ error: "not found" }, 404);
    await endClass(cls.id);
    return c.json({ ok: true });
});

// Teacher: permanently delete a class.
app.post("/api/classes/:id/delete", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    const cls = await getOwnedClass(c.req.param("id"), user!.id);
    if (!cls) return c.json({ error: "not found" }, 404);
    await deleteClass(cls.id);
    return c.json({ ok: true });
});

// --- Session routes ---

// The caller's live sessions, for the sidebar's "Active" group.
// Registered before "/:id" so the literal path wins over the param route.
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

// Live updates for the sidebar's "Active" group. Pushes a "sessions" event
// whenever this user's session set changes (create / delete / status), plus a
// periodic ping to keep the stream alive through proxies. Registered before
// "/:id" so the literal path wins.
app.get("/api/sessions/events", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const userId = user.id;

    return streamSSE(c, async (stream) => {
        let pending = false;
        let wake: (() => void) | null = null;
        const unsubscribe = subscribeSessionEvents((uid) => {
            if (uid !== userId) return;
            pending = true;
            wake?.();
            wake = null;
        });
        stream.onAbort(() => {
            unsubscribe();
            wake?.();
            wake = null;
        });

        // Prompt an initial load so the client is in sync on connect.
        await stream.writeSSE({ event: "sessions", data: "init" });

        try {
            while (!stream.aborted) {
                // Flush a pending change first (covers events that arrived between
                // iterations, before we started awaiting again).
                if (pending) {
                    pending = false;
                    await stream.writeSSE({
                        event: "sessions",
                        data: "changed",
                    });
                    continue;
                }
                // Wait for the next change or the heartbeat interval. The inner
                // pending re-check closes the gap between this check and assigning wake.
                await Promise.race([
                    new Promise<void>((resolve) => {
                        wake = resolve;
                        if (pending) resolve();
                    }),
                    stream.sleep(25_000),
                ]);
                if (stream.aborted) break;
                if (!pending)
                    await stream.writeSSE({ event: "ping", data: "" });
            }
        } finally {
            unsubscribe();
        }
    });
});

// Live launch progress for a single tutorial start. The client generates a
// launchId, opens this stream, then POSTs /api/sessions with that launchId; the
// POST publishes coarse phase messages (downloading/extracting/starting) plus a
// terminal "ready"/"error", at which point the stream closes. Registered before
// "/:id" so the literal path wins.
app.get("/api/sessions/launch/:launchId/events", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const launchId = c.req.param("launchId");

    return streamSSE(c, async (stream) => {
        let queue: LaunchEvent[] = [];
        let wake: (() => void) | null = null;
        const unsubscribe = subscribeLaunch(launchId, (ev) => {
            queue.push(ev);
            wake?.();
            wake = null;
        });
        stream.onAbort(() => {
            unsubscribe();
            wake?.();
            wake = null;
        });

        try {
            while (!stream.aborted) {
                if (queue.length) {
                    const batch = queue;
                    queue = [];
                    let terminal = false;
                    for (const ev of batch) {
                        await stream.writeSSE({
                            event: ev.kind,
                            data: JSON.stringify(ev),
                        });
                        if (
                            ev.kind === "progress" &&
                            (ev.phase === "ready" || ev.phase === "error")
                        )
                            terminal = true;
                    }
                    if (terminal) break; // launch finished — close the stream
                    continue;
                }
                await Promise.race([
                    new Promise<void>((resolve) => {
                        wake = resolve;
                        if (queue.length) resolve();
                    }),
                    stream.sleep(25_000),
                ]);
                if (stream.aborted) break;
                if (!queue.length)
                    await stream.writeSSE({ event: "ping", data: "" });
            }
        } finally {
            unsubscribe();
        }
    });
});

app.get("/api/sessions/:id", (c) => {
    const id = c.req.param("id");
    const session = getSession(id);
    if (!session) return c.json(null, 404);
    const response: SessionInfoResponse = {
        services: session.serviceNames,
        primary: session.primaryService,
        exposedPorts: session.exposedPorts,
        proxyConfig: buildProxyConfig(id),
        status: getSessionStatus(id) ?? "running",
    };
    return c.json(response);
});

// Reset a session: destroy + recreate its containers (clears volumes).
app.post("/api/sessions/:id/reset", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id");
    const owner = getSessionOwner(id);
    if (owner && owner !== user.id && !canTeach(user))
        return c.json({ error: "forbidden" }, 403);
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

// Stop a session: tear down its containers + volumes permanently.
app.post("/api/sessions/:id/delete", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id");
    const owner = getSessionOwner(id);
    if (owner && owner !== user.id && !canTeach(user))
        return c.json({ error: "forbidden" }, 403);
    try {
        await deleteSession(id);
        return c.json({ ok: true });
    } catch (err) {
        sessionLog.error({ err, id }, "POST /api/sessions/:id/delete FAILED");
        return c.json({ error: "failed to delete session" }, 500);
    }
});

// Tear down all of the caller's sessions — called by a student just before
// sign-out (their anonymous account becomes unreachable afterward).
app.post("/api/sessions/mine/teardown", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    if (!isStudent(user)) return c.json({ ok: true, skipped: true });
    await teardownSessionsForUser(user.id).catch((err) =>
        sessionLog.error({ err, userId: user.id }, "student teardown failed"),
    );
    return c.json({ ok: true });
});

app.post("/api/sessions", async (c) => {
    // Optional client-supplied launchId: the browser opens an SSE on it first,
    // then POSTs here so we can stream coarse progress while containers come up.
    let launchId: string | undefined;
    let lastMsg = "";
    // Publish progress to every active channel: the client-supplied launchId AND,
    // once it exists, the durable sessionId. The sessionId channel (with replay)
    // lets a client that navigates away and returns mid-creation pick the stream
    // back up by sessionId.
    const channelIds = new Set<string>();
    const emit = (ev: LaunchEvent) => {
        if (channelIds.size === 0) return;
        // Dedupe consecutive identical coarse messages; always forward raw output.
        if (ev.kind === "progress") {
            if (ev.message === lastMsg) return;
            lastMsg = ev.message;
        }
        for (const id of channelIds) publishLaunch(id, ev);
    };

    try {
        const user = c.get("user");
        if (!user) return c.json({ error: "unauthorized" }, 401);

        const body = (await c.req.json()) as {
            slug: string;
            launchId?: string;
        };
        launchId = body.launchId;
        if (launchId) channelIds.add(launchId);
        sessionLog.info(
            { slug: body.slug, userId: user.id, launchId },
            "POST /api/sessions",
        );
        if (!body.slug) {
            return c.json({ error: "slug is required" }, 400);
        }

        // Class students may only launch tutorials in their active class (and the
        // launch is tracked). Registered users/teachers/admins can launch anything.
        let ownerClassId: string | undefined;
        if (isStudent(user)) {
            const enr = await getActiveEnrollmentForUser(user.id);
            if (!enr || !enr.class.tutorialSlugs.includes(body.slug)) {
                return c.json(
                    { error: "Tutorial not available in your class" },
                    403,
                );
            }
            ownerClassId = enr.class.id;
        }

        // Dedupe: if the caller already has a live session for this tutorial,
        // return it (the terminal WS connect auto-resumes a suspended/stopped one)
        // instead of spawning a duplicate set of containers.
        const existing = await findUserSessionForSlug(user.id, body.slug);
        if (existing) {
            sessionLog.info(
                {
                    sessionId: existing.id,
                    slug: body.slug,
                    status: existing.status,
                },
                "resuming existing session",
            );
            // Only signal ready if it actually is; a still-"creating" dedupe hit means
            // another launch is in flight — the client will follow its sessionId stream.
            if (existing.status === "running") {
                emit({
                    kind: "progress",
                    phase: "ready",
                    message: "Session ready",
                });
            }
            const response: SessionResponse = {
                sessionId: existing.id,
                services: existing.serviceNames,
                primary: existing.primaryService,
                exposedPorts: existing.exposedPorts,
                proxyConfig: buildProxyConfig(existing.id),
                status: existing.status,
            };
            return c.json(response);
        }

        const info = getSessionInfo(body.slug);
        sessionLog.debug(
            info
                ? {
                      composePath: info.composePath,
                      primary: info.primary,
                      serviceNames: info.serviceNames,
                      data: info.shells,
                  }
                : {},
            "getSessionInfo result",
        );
        if (!info) {
            return c.json({ error: `Tutorial "${body.slug}" not found` }, 404);
        }

        const sessionId = crypto.randomUUID();
        sessionLog.info({ sessionId, slug: body.slug }, "creating session");

        // Persist the session as "creating" up front so it shows in the sidebar
        // immediately (with a spinner) while images pull and containers come up,
        // rather than only appearing once everything is ready.
        await createPendingSession(sessionId, {
            composePath: info.composePath,
            slug: body.slug,
            shells: info.shells,
            primaryService: info.primary,
            serviceNames: info.serviceNames,
            containers: new Map(),
            portCache: new Map(),
            exposedPorts: [],
            userId: user.id,
            classId: ownerClassId,
        });
        channelIds.add(sessionId); // mirror progress to the durable sessionId stream
        emit({
            kind: "progress",
            phase: "pulling",
            message: "Preparing session…",
        });

        // Start all services via docker compose, streaming the raw pull/extract/
        // start output (terminal-style) plus coarse phase messages to the user.
        try {
            await composeUp(sessionId, info.composePath, body.slug, (line) => {
                emit({ kind: "output", line });
                const ev = parseComposeLine(line);
                if (ev) emit(ev);
            });
        } catch (composeErr) {
            // Drop the half-created "creating" row so it doesn't linger in the sidebar.
            await deleteSession(sessionId).catch(() => {
                /* best-effort cleanup */
            });
            throw composeErr;
        }
        sessionLog.info({ sessionId }, "containers started");

        // Get container IDs from Docker
        const containers = await getSessionContainers(sessionId);
        sessionLog.debug({ sessionId, data: containers }, "session containers");

        if (containers.size === 0) {
            sessionLog.warn(
                { sessionId },
                "no containers found after composeUp",
            );
        }

        // Discover published ports from running containers
        const exposedPorts: ExposedPort[] = [];
        for (const [service, containerId] of containers) {
            const ports = await getContainerPublishedPorts(containerId);
            for (const port of ports) {
                exposedPorts.push({ service, port });
            }
        }
        sessionLog.debug(
            { sessionId, exposedPorts },
            "discovered exposed ports",
        );

        // Flip the session to running with its real containers + published ports.
        await markSessionRunning(sessionId, containers, exposedPorts);

        // Track the launch for the teacher's class view (students only).
        if (ownerClassId) {
            await recordTutorialStart({
                classId: ownerClassId,
                userId: user.id,
                slug: body.slug,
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
        emit({ kind: "progress", phase: "ready", message: "Session ready" });

        const response: SessionResponse = {
            sessionId,
            services: info.serviceNames,
            primary: info.primary,
            exposedPorts,
            proxyConfig: buildProxyConfig(sessionId),
            status: "running",
        };
        return c.json(response);
    } catch (err) {
        sessionLog.error({ err, launchId }, "POST /api/sessions FAILED");
        emit({
            kind: "progress",
            phase: "error",
            message: "Failed to start session",
        });
        return c.json({ error: "failed to start session" }, 500);
    }
});

// --- WebSocket route for terminal sessions ---

app.get(
    "/ws/session",
    async (c, next) => {
        const sessionId = c.req.query("id");
        const service = c.req.query("service");
        wsLog.info({ sessionId, service }, "WebSocket upgrade request");
        if (!sessionId) return c.text("Missing session ID", 400);

        // Require a valid auth session, and (if the terminal session has an owner)
        // require the caller to be that owner.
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

        // Acquire the session — resumes a suspended (unpause) or stopped (start)
        // session before attaching the terminal.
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
        const service = c.req.query("service");
        let handle: { execId: string; socket: Duplex } | null = null;

        // Determine target container and shell
        let targetContainerId: string | undefined;
        let targetShell = "/bin/sh";

        if (service && session.containers.has(service)) {
            targetContainerId = session.containers.get(service);
            targetShell = session.shells.get(service) || "/bin/sh";
        } else {
            // Default to primary service
            targetContainerId = session.containers.get(session.primaryService);
            targetShell =
                session.shells.get(session.primaryService) || "/bin/sh";
        }
        wsLog.debug(
            {
                service: service || session.primaryService,
                targetContainerId: targetContainerId?.slice(0, 12),
                targetShell,
            },
            "target resolved",
        );

        return {
            async onOpen(_event, ws) {
                if (!targetContainerId) {
                    wsLog.error("No container ID found for service");
                    ws.close();
                    return;
                }
                try {
                    handle = await execSession(targetContainerId, targetShell);
                    handle.socket.on("data", (chunk: Buffer) => {
                        if (ws.readyState === WS_OPEN)
                            ws.send(new Uint8Array(chunk));
                    });
                    handle.socket.on("end", () => ws.close());
                    handle.socket.on("error", (err: Error) => {
                        wsLog.error({ err }, "Docker stream error");
                        ws.close();
                    });
                } catch (err) {
                    wsLog.error({ err }, "Failed to exec in container");
                    ws.close();
                }
            },
            onMessage(event) {
                if (!handle) return;
                if (typeof event.data === "string") {
                    try {
                        const msg = JSON.parse(event.data);
                        if (msg.type === "resize") {
                            resizeExec(handle.execId, msg.cols, msg.rows);
                            return;
                        }
                    } catch {
                        /* not JSON — raw terminal input, pass through */
                    }
                    handle.socket.write(event.data);
                } else {
                    handle.socket.write(Buffer.from(event.data as ArrayBuffer));
                }
            },
            onClose() {
                if (handle) handle.socket.end();
                releaseSession(sessionId);
            },
        };
    }),
);

// --- Static frontend (production build) ---
// Serve the built SPA from the frontend dist dir. All /api and /ws routes above
// take precedence; anything else falls through to a static asset, with an
// index.html fallback so client-side (TanStack) routes resolve on hard reload.
// Resolve relative to this module so it works regardless of the launch cwd.
const FRONTEND_DIST = process.env.FRONTEND_DIST
    ? resolve(process.env.FRONTEND_DIST)
    : resolve(dirname(fileURLToPath(import.meta.url)), "../frontend/dist");

if (existsSync(FRONTEND_DIST)) {
    logger.info({ dir: FRONTEND_DIST }, "Serving frontend production build");
    app.use("/*", serveStatic({ root: FRONTEND_DIST }));
    // SPA fallback: serve index.html for any unmatched (non-asset) path, except
    // API/WS routes — those should still 404 rather than return HTML.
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

// --- Server startup ---

const server = serve({ fetch: app.fetch, port }, (info) => {
    logger.info({ port: info.port }, "Backend running");
});

// Background sweep: auto-end expired classes (also runs once on boot).
await sweepExpiredClasses();
const classSweepTimer = setInterval(
    sweepExpiredClasses,
    CLASS_SWEEP_INTERVAL_MS,
);

// Background sweep: pause idle sessions, then stop long-idle suspended ones.
const idleSweepTimer = setInterval(() => {
    idleSweep().catch((err) => logger.error({ err }, "idle sweep failed"));
}, IDLE_SWEEP_INTERVAL_MS);

// Unified upgrade handler: proxy WS first, then hono-ws for terminal routes
server.on("upgrade", async (request, socket, head) => {
    // 1. Host-based proxy WebSocket connections
    if (PROXY_HOST_ENABLED) {
        const handled = await handleHostProxyUpgrade(request, socket, head);
        if (handled) return;
    }

    // 2. Hono-ws upgrade (replicates injectWebSocket logic)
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

    // Terminate live terminal sockets. wss.close() only stops accepting NEW
    // connections; existing ones would otherwise keep the process (and the HTTP
    // server below) alive indefinitely.
    for (const client of wss.clients) client.terminate();
    wss.close();

    // server.close() waits for in-flight connections to drain, but the SSE stream
    // (/api/sessions/events) and HTTP keep-alive sockets never close on their own,
    // so force them shut after asking nicely.
    server.close(() => {
        logger.info("Shutdown complete");
        process.exit(0);
    });
    // closeAllConnections exists on http.Server at runtime; ServerType is a
    // http/http2 union so TS can't see it on every member.
    (server as { closeAllConnections?: () => void }).closeAllConnections?.();

    // Hard cap: if some handle still won't release, don't hang forever.
    setTimeout(() => {
        logger.warn("Forcing shutdown after timeout");
        process.exit(1);
    }, 5000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
