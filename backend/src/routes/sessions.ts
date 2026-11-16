import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { App } from "../http/context.js";
import { json, requireUser } from "../http/guards.js";
import { createRateLimiter } from "../http/rate-limit.js";
import { sseStream } from "../http/sse.js";
import { port } from "../config.js";
import { canTeach, isAdmin, isStudent } from "../../../shared/roles.js";
import type { AuthUser } from "../auth.js";
import { getActiveEnrollmentForUser, teacherOwnsClass } from "../classes.js";
import { sessionLog } from "../debug.js";
import type {
    MineSessionResponse,
    ProxyConfig,
    Session,
    SessionContainersResponse,
    SessionResponse,
} from "../types.js";
import { listSessionContainers, summariseHealth } from "../sessions/docker.js";
import {
    hasLaunchChannel,
    isFinalLaunchEvent,
    subscribeLaunch,
} from "../sessions/launch-progress.js";
import { PROXY_HOST_ENABLED, PROXY_HOST_DOMAIN } from "../sessions/proxy.js";
import {
    deleteSession,
    findUserSessionForSlug,
    getPersistedSessionOwnership,
    getSession,
    getSessionsForUser,
    launchSession,
    resetSession,
    sessionEvents,
    sessionShortId,
    setSessionPage,
    teardownSessionsForUser,
    type SessionSummary,
} from "../sessions/sessions.js";
import { killTerminal, listTerminals, terminalEvents } from "../sessions/terminals.js";
import { getLaunchSpec, isDraftTutorial } from "../tutorials/tutorials.js";

// Keyed on the user id, not the address: the route is authenticated, and an account is harder to rotate than an IP.
const launchRateLimiter = createRateLimiter({ windowMs: 60_000, max: 10 });

// Each session is a running set of containers, so without a cap one account can occupy the host.
const MAX_SESSIONS_PER_USER = Math.max(
    1,
    Math.trunc(Number(process.env.MAX_SESSIONS_PER_USER)) || 5,
);

function proxyConfig(sessionId: string): ProxyConfig {
    return {
        hostEnabled: PROXY_HOST_ENABLED,
        hostDomain: PROXY_HOST_DOMAIN,
        backendPort: port,
        shortSessionId: sessionShortId(sessionId),
    };
}

function toResponse(s: SessionSummary): SessionResponse {
    return {
        sessionId: s.id,
        services: s.serviceNames,
        primary: s.primaryService,
        exposedPorts: s.exposedPorts,
        proxyConfig: proxyConfig(s.id),
        status: s.status,
    };
}

function runtimeResponse(sessionId: string, session: Session): SessionResponse {
    return toResponse({
        id: sessionId,
        slug: session.slug,
        status: session.status,
        primaryService: session.primaryService,
        serviceNames: [...session.terminals.keys()],
        exposedPorts: session.exposedPorts,
    });
}

// The owner, any admin, or a teacher for sessions in a class they run. The class scope matters: a bare canTeach() check let any teacher reset or delete any session on the host.
async function mayAccess(
    user: AuthUser,
    owner: { userId: string; classId?: string | null },
): Promise<boolean> {
    if (owner.userId === user.id || isAdmin(user)) return true;
    return (
        user.role === "teacher" &&
        !!owner.classId &&
        (await teacherOwnsClass(owner.classId, user.id))
    );
}

/** Loads the session named by `:id` and checks the caller may act on it. */
const withSession = createMiddleware<{
    Variables: { user: AuthUser; session: Session; sessionId: string };
}>(async (c, next) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id") ?? "";
    const session = getSession(id);
    if (!session) return c.json({ error: "not found" }, 404);
    if (!(await mayAccess(user, session))) return c.json({ error: "forbidden" }, 403);
    c.set("session", session);
    c.set("sessionId", id);
    await next();
});

export function registerSessionRoutes(app: App): void {
    app.get("/api/sessions/mine", requireUser, async (c) => {
        const mine = await getSessionsForUser(c.get("user").id);
        const response: MineSessionResponse[] = mine.map((s) => ({
            id: s.id,
            slug: s.slug,
            status: s.status,
            exposedPorts: s.exposedPorts,
            proxyConfig: proxyConfig(s.id),
        }));
        return c.json(response);
    });

    // Called by a student just before sign-out, after which their anonymous account is unreachable.
    app.post("/api/sessions/mine/teardown", requireUser, async (c) => {
        const user = c.get("user");
        if (!isStudent(user)) return c.json({ ok: true, skipped: true });
        await teardownSessionsForUser(user.id);
        return c.json({ ok: true });
    });

    // "sessions" says the caller's session list changed; "terminals" carries the id of a session whose terminal list changed.
    app.get("/api/sessions/events", requireUser, (c) => {
        const userId = c.get("user").id;
        return sseStream(c, (push) => {
            // Prompt an initial load so the client is in sync on connect.
            push({ event: "sessions", data: "init" });
            const offSessions = sessionEvents.subscribe((uid) => {
                if (uid === userId) push({ event: "sessions", data: "changed" });
            });
            const offTerminals = terminalEvents.subscribe((sessionId) => {
                if (getSession(sessionId)?.userId === userId) push({ event: "terminals", data: sessionId });
            });
            return () => {
                offSessions();
                offTerminals();
            };
        });
    });

    // Progress of a session that is still "creating", replayed from the start. A failed launch deletes its session, so a missing session with a channel is still served: that channel holds the error.
    app.get("/api/sessions/:id/launch", requireUser, async (c) => {
        const id = c.req.param("id");
        const session = getSession(id);
        if (session ? !(await mayAccess(c.get("user"), session)) : !hasLaunchChannel(id)) {
            return c.json({ error: "not found" }, 404);
        }
        return sseStream(
            c,
            (push) => subscribeLaunch(id, (ev) => push({ event: ev.kind, data: JSON.stringify(ev) })),
            { isLast: (m) => m.event === "progress" && isFinalLaunchEvent(JSON.parse(m.data as string)) },
        );
    });

    app.get("/api/sessions/:id", withSession, (c) =>
        c.json(runtimeResponse(c.get("sessionId"), c.get("session"))),
    );

    // Polled by the tutorial page, so it must stay cheap: one listContainers call.
    app.get("/api/sessions/:id/containers", withSession, async (c) => {
        let response: SessionContainersResponse;
        try {
            const containers = await listSessionContainers(c.get("sessionId"));
            response = {
                health: summariseHealth(containers),
                containers: containers.map(({ service, state, status }) => ({ service, state, status })),
            };
        } catch (err) {
            // Docker being unreachable should not break the learner's page; the indicator shows "unknown".
            sessionLog.error({ err, id: c.get("sessionId") }, "listing session containers failed");
            response = { health: "unknown", containers: [] };
        }
        return c.json(response);
    });

    app.post("/api/sessions/:id/reset", withSession, async (c) => {
        const id = c.get("sessionId");
        try {
            await resetSession(id);
            return c.json(runtimeResponse(id, c.get("session")));
        } catch (err) {
            sessionLog.error({ err, id }, "session reset failed");
            return c.json({ error: "failed to reset session" }, 500);
        }
    });

    // Execs outlive the WebSocket, so a reloading client uses this to rebuild its tabs and reattach.
    app.get("/api/sessions/:id/terminals", withSession, (c) =>
        c.json({ terminals: listTerminals(c.get("sessionId")) }),
    );

    // An explicit close, because a detach alone cannot tell a closed tab from navigating away.
    app.post("/api/sessions/:id/terminals/:termId/close", withSession, (c) => {
        killTerminal(c.get("sessionId"), c.req.param("termId"));
        return c.json({ ok: true });
    });

    app.post(
        "/api/sessions/:id/page",
        withSession,
        json(z.object({ page: z.number().int().positive() })),
        async (c) => {
            await setSessionPage(c.get("sessionId"), c.req.valid("json").page);
            return c.json({ ok: true });
        },
    );

    // Not behind withSession: a session can be missing from the in-memory map (after a failed rehydrate) yet still have a row and containers, so authorize against the row.
    app.post("/api/sessions/:id/delete", requireUser, async (c) => {
        const id = c.req.param("id");
        const owner = getSession(id) ?? (await getPersistedSessionOwnership(id));
        if (!owner) return c.json({ error: "not found" }, 404);
        if (!(await mayAccess(c.get("user"), owner))) return c.json({ error: "forbidden" }, 403);
        try {
            await deleteSession(id);
            return c.json({ ok: true });
        } catch (err) {
            sessionLog.error({ err, id }, "session delete failed");
            return c.json({ error: "failed to delete session" }, 500);
        }
    });

    // Returns at once. A new session comes back as "creating"; the client follows GET /api/sessions/:id/launch until it is ready.
    app.post(
        "/api/sessions",
        requireUser,
        json(z.object({ slug: z.string().min(1) })),
        async (c) => {
            const user = c.get("user");
            const { slug } = c.req.valid("json");
            if (!launchRateLimiter(user.id)) {
                return c.json({ error: "Too many launches — try again shortly" }, 429);
            }

            // Staff can launch a draft: that is how they test one before publishing.
            if (isDraftTutorial(slug) && !canTeach(user)) {
                return c.json({ error: "Tutorial not available" }, 403);
            }

            // Class students may only launch tutorials in their active class, and the launch is tracked against it.
            let classId: string | undefined;
            if (isStudent(user)) {
                const enr = await getActiveEnrollmentForUser(user.id);
                if (!enr || !enr.class.tutorialSlugs.includes(slug)) {
                    return c.json({ error: "Tutorial not available in your class" }, 403);
                }
                classId = enr.class.id;
            }

            // Reopening a tutorial returns its session instead of starting duplicate containers.
            const existing = await findUserSessionForSlug(user.id, slug);
            if (existing) return c.json(toResponse(existing));

            // The quota applies only to new containers. Resuming is exempt: blocking it would strand a user at their limit.
            const open = (await getSessionsForUser(user.id)).length;
            if (open >= MAX_SESSIONS_PER_USER) {
                return c.json(
                    {
                        error: `You have ${open} tutorials open (limit ${MAX_SESSIONS_PER_USER}). Stop one before starting another.`,
                    },
                    409,
                );
            }

            const spec = getLaunchSpec(slug);
            if (!spec) return c.json({ error: `Tutorial "${slug}" not found` }, 404);

            const sessionId = await launchSession({ userId: user.id, slug, classId, spec });
            sessionLog.info({ sessionId, slug, userId: user.id }, "session launch started");
            return c.json(runtimeResponse(sessionId, getSession(sessionId)!));
        },
    );
}
