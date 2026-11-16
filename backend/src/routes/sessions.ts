import { streamSSE } from "hono/streaming";
import type { App } from "../http/context.js";
import { createRateLimiter } from "../http/rate-limit.js";
import { createWakeLatch } from "../http/sse.js";
import { port } from "../config.js";
import { canTeach, isAdmin, isStudent } from "../auth.js";
import type { AuthUser } from "../auth.js";
import { getActiveEnrollmentForUser, teacherOwnsClass } from "../classes.js";
import { sessionLog } from "../debug.js";
import { recordTutorialStart } from "../tracking.js";
import type {
    ProxyConfig,
    SessionResponse,
    SessionInfoResponse,
    MineSessionResponse,
    SessionContainersResponse,
} from "../types.js";
import {
    composeUp,
    getSessionContainers,
    getSessionContainerStates,
    summariseHealth,
} from "../sessions/docker.js";
import {
    publishLaunch,
    subscribeLaunch,
    parseComposeLine,
} from "../sessions/launch-progress.js";
import type { LaunchEvent } from "../sessions/launch-progress.js";
import { PROXY_HOST_ENABLED, PROXY_HOST_DOMAIN } from "../sessions/proxy.js";
import {
    createPendingSession,
    markSessionRunning,
    getSession,
    getSessionStatus,
    deleteSession,
    resetSession,
    setSessionPage,
    getPersistedSessionOwnership,
    findUserSessionForSlug,
    getSessionsForUser,
    teardownSessionsForUser,
    subscribeSessionEvents,
    sessionShortId,
    getSessionOwner,
    discoverExposedPorts,
} from "../sessions/sessions.js";
import {
    listTerminals,
    killTerminal,
    subscribeTerminalEvents,
} from "../sessions/terminals.js";
import { getSessionInfo, isDraftTutorial } from "../tutorials/tutorials.js";

const SSE_HEARTBEAT_MS = 25_000;

// Keyed on the user id, not the address: the route is authenticated, and an account is harder to rotate than an IP.
const launchRateLimiter = createRateLimiter({ windowMs: 60_000, max: 10 });

// Each session is a running set of containers, so without a cap one account can occupy the host.
const MAX_SESSIONS_PER_USER = Math.max(
    1,
    Math.trunc(Number(process.env.MAX_SESSIONS_PER_USER)) || 5,
);

function buildProxyConfig(sessionId: string): ProxyConfig {
    return {
        hostEnabled: PROXY_HOST_ENABLED,
        hostDomain: PROXY_HOST_DOMAIN,
        backendPort: port,
        shortSessionId: sessionShortId(sessionId),
    };
}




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

export function registerSessionRoutes(app: App): void {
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
}
