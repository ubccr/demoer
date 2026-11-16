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

// Boot-time reconciliation (session rehydrate + tutorial-history cleanup) and
// server startup live in main() at the bottom of this file.

const CLASS_SWEEP_INTERVAL_MS = 30_000;
const IDLE_SWEEP_INTERVAL_MS = 60_000;
const SSE_HEARTBEAT_MS = 25_000;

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
// Address to listen on. Unset means every interface, which is what a bare
// development run wants. Behind a reverse proxy on the same host, set it to
// 127.0.0.1 so that nothing else — tutorial containers included — reaches the
// backend directly.
const hostname = process.env.BACKEND_HOST?.trim() || undefined;
const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:3000";

const WS_OPEN = 1;

// Only the configured frontend may make credentialed cross-origin requests.
// Everything else is rejected — reflecting arbitrary origins with credentials
// enabled would let any website act as a logged-in user.
//
// The proxy's per-session subdomains are deliberately NOT allowed. They serve
// content a learner controls (they have a root shell in the container), and they
// are same-site with the app, so their requests carry the SameSite=Lax session
// cookie. Allowing them let a page served from any tutorial container read the
// API as whoever visited it — including /api/classes, which returns invite codes.
// Container content is opened in a new tab, never framed, so nothing legitimate
// needs to call the API from those origins.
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

// Host-based proxy middleware (must be before other routes)
if (PROXY_HOST_ENABLED) {
    app.use("*", hostProxyMiddleware);
}

// CORS middleware. Same-origin requests carry no Origin header and bypass
// CORS entirely; for cross-origin ones, only allow-listed origins are echoed.
app.use(
    "/api/*",
    cors({
        origin: (origin) => (isAllowedOrigin(origin) ? origin : null),
        allowMethods: ["GET", "POST", "OPTIONS"],
        allowHeaders: ["Content-Type", "Authorization", "Cookie"],
        credentials: true,
    }),
);

// CSRF: reject state-changing requests that come from an origin other than the
// frontend.
//
// CORS alone is not enough. It governs whether a response may be *read*; the
// request runs either way. The session cookie is SameSite=Lax, so any same-site
// origin — notably a tutorial container on a proxy subdomain — can fire a POST
// that carries it, and several write routes (session delete, reset, class end)
// need no request body, so a plain HTML form is sufficient.
//
// A missing Origin is allowed deliberately. Browsers always send Origin on
// cross-origin writes, so its absence means a non-browser client; the CLI posts
// to /api/sessions without one (cli/src/api.ts). This is a CSRF defence, not an
// authentication mechanism — every route still enforces auth itself.
//
// /api/auth/* is NOT exempt, though better-auth checks trustedOrigins itself.
// Its check runs only when the request carries a Cookie header, and two of its
// endpoints add a Sec-Fetch-based check on top — but sign-in/anonymous has
// neither, so a cookie-less cross-site POST reached it. That mints an account
// (which any HTTP client can do anyway) and, worse, returns a Set-Cookie that
// replaces the session of whoever's browser was made to send it. Checking here
// too costs nothing: the frontend always sends its own Origin, and the CLI
// sends none.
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

// --- better-auth ---

// Credential endpoints are the brute-force targets: sign-in guesses passwords,
// sign-up enumerates existing accounts, and sign-in/anonymous mints user rows
// for free. better-auth ships its own limiter, but it is unusable here on two
// counts: it enables itself only when NODE_ENV=production, which nothing in this
// project sets, and it resolves the caller from forwarded headers alone — with
// no reverse proxy in front there is no such header, so every caller collapses
// into one shared bucket and ordinary logins start failing. Limit these paths
// here instead, keyed by the same clientKey() as the rest of the API.
//
// Each prefix gets its own bucket so a burst of sign-ups cannot lock out
// sign-in. Sub-paths are included: "/sign-in" covers /sign-in/email and
// /sign-in/anonymous.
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
        // `message` (not `error`) matches better-auth's own error shape, so the
        // auth client surfaces this the same way it does a rejected password.
        return c.json({ message: "Too many attempts — try again shortly" }, 429);
    }
    await next();
});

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

// --- Authoring routes (teachers and admins; see authoring.ts) ---
// Registered before the reader routes so its /api/authoring/* guard middleware
// is in place ahead of any handler beneath that prefix.
registerAuthoringRoutes(app);

// --- Tutorial routes (database-backed, falling back to disk; scoped by class) ---

app.get("/api/tutorials", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    // Drafts are work in progress and must not reach a learner. Only staff, who
    // are the people writing them, see them in the listing.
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
    // A draft reads as "not there" to everyone but staff — except to someone who
    // already has it running, so that un-publishing never breaks a learner
    // mid-session.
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

// Serve a tutorial image. Deliberately not under /api/authoring: learners read
// this, so it carries the same access rules as the tutorial itself.
app.get("/api/content/:slug/assets/:name", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const slug = c.req.param("slug");
    const name = c.req.param("name");

    // Class students are scoped to their class's tutorials, or they could
    // enumerate images from material they were never given.
    if (isStudent(user)) {
        const enr = await getActiveEnrollmentForUser(user.id);
        if (!enr || !enr.class.tutorialSlugs.includes(slug))
            return c.json({ error: "forbidden" }, 403);
    }
    if (isDraftTutorial(slug) && !canTeach(user)) return c.json({ error: "not found" }, 404);

    const row = getDbTutorialBySlug(slug);
    if (!row) return c.json({ error: "not found" }, 404);
    // Exact match on the name — no path is built from it, so there is nothing to
    // traverse.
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
        // The type was sniffed from the bytes, but nosniff keeps the browser
        // from second-guessing it, and the CSP neuters anything that is not
        // actually an image.
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
        "Cache-Control": "private, max-age=300",
        ETag: etag,
    });
});

// --- Status route (machine resources — admins only) ---

app.get("/api/status", async (c) => {
    if (!isAdmin(c.get("user"))) return c.json({ error: "forbidden" }, 403);
    try {
        return c.json(await getStatus());
    } catch (err) {
        logger.error({ err }, "GET /api/status FAILED");
        return c.json({ error: "failed to load status" }, 500);
    }
});

// --- Activity events route (in-memory user activity log — admins only) ---

app.get("/api/events", async (c) => {
    if (!isAdmin(c.get("user"))) return c.json({ error: "forbidden" }, 403);
    try {
        return c.json({ events: await getRecentEvents(), generatedAt: Date.now() });
    } catch (err) {
        logger.error({ err }, "GET /api/events FAILED");
        return c.json({ error: "failed to load events" }, 500);
    }
});

// Tail a session container's logs (admins only). Restricted to demoer-labeled
// containers so the endpoint can't read arbitrary host containers.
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
        // What this user may do in the authoring UI. Purely so the client can
        // hide what it should not offer — every route enforces its own rules and
        // never trusts these values coming back.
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

// --- Class routes ---

// Reverse proxies between the internet and this server. The Traefik setup in
// deploy/ is exactly one hop; set to 0 when the server is reached directly.
const TRUSTED_PROXY_HOPS = Math.max(
    0,
    Math.trunc(Number(process.env.TRUSTED_PROXY_HOPS ?? 1)) || 0,
);

// Proxies reached over a public address. Loopback and private addresses are
// trusted with no configuration — the shipped Traefik setup runs on this host — so this
// is only for a proxy on a separate, publicly addressed machine.
const TRUSTED_PROXY_ADDRS = new Set(
    (process.env.TRUSTED_PROXY_ADDRS ?? "")
        .split(",")
        .map((addr) => addr.trim().toLowerCase())
        .filter(Boolean),
);

// Whether the machine that opened this connection may be believed about
// X-Forwarded-For. Node reports an IPv4 peer on a dual-stack socket in the
// IPv4-mapped form (::ffff:127.0.0.1), so normalise before matching.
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

// An operator whose proxy is neither local nor private has to be told why their
// limits collapsed into one bucket. Throttled, because the trigger is a header
// an untrusted client controls and must not be able to flood the log with.
let lastForwardedWarnAt = 0;

// Client identity for rate limiting.
//
// X-Forwarded-For is append-only and attacker-controlled on the LEFT: a client
// can send its own header and a reverse proxy appends the peer
// it actually saw. So the trustworthy entry is counted from the right, one
// position per proxy we sit behind. Reading the leftmost entry — as this used to
// — let anyone reset their own rate-limit bucket by rotating the header, which
// defeated the invite-code brute-force limiter entirely.
//
// Counting from the right is only sound if a proxy of ours appended the entry we
// land on. TRUSTED_PROXY_HOPS alone cannot establish that: it defaults to 1, the
// packaged env file ships it commented out, and a deployment that exposes this
// server directly therefore counted one hop into a header written entirely by
// the caller — handing every client its own bucket, which is the same bypass
// again. So the header is read only when the peer is one we would proxy from.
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
    // Fewer entries than proxies means the header did not come from our own
    // chain, so none of it is trustworthy.
    return hops[hops.length - TRUSTED_PROXY_HOPS] ?? socketAddress;
}

// Joining is unauthenticated and the invite code is short — rate-limit it so
// codes can't be brute-forced.
const joinRateLimiter = createRateLimiter({ windowMs: 60_000, max: 15 });

// Launching a tutorial pulls images and starts containers, so it is by far the
// most expensive thing an authenticated caller can ask for. Keyed on the user id
// rather than the client address: the route is authenticated, and an account is
// harder to rotate than an IP.
const launchRateLimiter = createRateLimiter({ windowMs: 60_000, max: 10 });

// Live sessions one account may hold at once. Each is a running set of
// containers, so without a cap a single account can occupy the host.
const MAX_SESSIONS_PER_USER = Math.max(
    1,
    Math.trunc(Number(process.env.MAX_SESSIONS_PER_USER)) || 5,
);

// Public: join a class with an invite code (mints/resumes a student session).
app.post("/api/classes/join", async (c) => {
    if (!joinRateLimiter(clientKey(c))) {
        return c.json({ error: "Too many attempts — try again shortly" }, 429);
    }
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
    // Admins see every teacher's classes; teachers see only their own.
    return c.json(await listClassesForTeacher(user!.id, isAdmin(user)));
});

// Teacher: class detail + student roster/activity. Admins may view any class.
app.get("/api/classes/:id", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    const detail = await getClassDetail(c.req.param("id"), user!.id, isAdmin(user));
    if (!detail) return c.json({ error: "not found" }, 404);
    return c.json(detail);
});

// Teacher: end a class early. Admins may end any class.
app.post("/api/classes/:id/end", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    const cls = await getOwnedClass(c.req.param("id"), user!.id, isAdmin(user));
    if (!cls) return c.json({ error: "not found" }, 404);
    await endClass(cls.id);
    return c.json({ ok: true });
});

// Teacher: extend a class's time remaining. Admins may extend any class.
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

// Teacher: open or close a class to new students. Admins may set any class.
// Students already enrolled are unaffected; this only gates the invite code.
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

// Teacher: permanently delete a class. Admins may delete any class.
app.post("/api/classes/:id/delete", async (c) => {
    const user = c.get("user");
    if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
    const cls = await getOwnedClass(c.req.param("id"), user!.id, isAdmin(user));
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
        const latch = createWakeLatch();
        let changed = false;
        // Sessions of this user whose terminal set changed since the last flush.
        const termChanged = new Set<string>();
        const unsubscribe = subscribeSessionEvents((uid) => {
            if (uid !== userId) return;
            changed = true;
            latch.signal();
        });
        // Terminal events carry only a sessionId, so resolve the owner here —
        // terminals.ts can't import sessions.ts without an import cycle.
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
                // Flush a change first (covers events that arrived while we
                // were writing rather than waiting).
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
                    // Launch finished — close the stream.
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

// Fail-closed access check for a single session. Access is granted to the
// session's owner, to any admin, and to a teacher only for sessions launched
// inside a class that teacher runs. Returns the error to send, or null when
// access is granted.
//
// The class scoping matters: a bare canTeach() check let any teacher reset or
// delete *any* session on the host, including an admin's own and those of other
// teachers' classes.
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

// Per-service container state for the health indicator beside the terminal.
// Polled by the tutorial page, so it must stay cheap: one listContainers call,
// no inspect per service, no stats.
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
        // Docker being unreachable is not the learner's problem to see as a
        // broken page; the indicator renders "unknown" and stays quiet.
        sessionLog.error({ err, id }, "GET /api/sessions/:id/containers FAILED");
        const response: SessionContainersResponse = {
            health: "unknown",
            containers: [],
        };
        return c.json(response);
    }
});

// Reset a session: destroy + recreate its containers (clears volumes).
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

// The session's live server-side terminals. Because execs outlive the WebSocket,
// a reloading client uses this to rebuild its tab bar and reattach to every shell
// it had open (including extra ones, whose ids are client-generated).
app.get("/api/sessions/:id/terminals", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id");
    const denied = await checkSessionAccess(user, id);
    if (denied) return c.json({ error: denied.error }, denied.status);
    return c.json({ terminals: listTerminals(id) });
});

// Explicitly close one terminal (the user closed the tab, rather than merely
// navigating away). Without this every detach would be ambiguous.
app.post("/api/sessions/:id/terminals/:termId/close", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id");
    const denied = await checkSessionAccess(user, id);
    if (denied) return c.json({ error: denied.error }, denied.status);
    killTerminal(id, c.req.param("termId"));
    return c.json({ ok: true });
});

// Stop a session: tear down its containers + volumes permanently.
app.post("/api/sessions/:id/delete", async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const id = c.req.param("id");
    // A session can be visible on the status page (derived from Docker) yet
    // missing from the in-memory map — e.g. after a failed rehydrate.
    // deleteSession falls back to the DB row / Docker labels for teardown, so
    // don't hard-require in-memory presence: authorize against the persisted row
    // instead, applying the same rule as checkSessionAccess (owner, admin, or a
    // teacher who runs the owning class).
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

// Record the tutorial page the caller is viewing (1-based). Surfaced on the
// admin status page so staff can see where each student is in the material.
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

// Progress fan-out for a launch: publishes to the client-supplied launchId
// channel AND, once it exists, the durable sessionId channel (whose replay lets
// a client that navigates away and returns mid-creation pick the stream back
// up by sessionId). Consecutive identical coarse messages are deduped; raw
// compose output is always forwarded.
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

// Dedupe: if the caller already has a live session for this tutorial, return
// it (the terminal WS connect auto-resumes a suspended/stopped one) instead of
// spawning a duplicate set of containers.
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
    // Only signal ready if it actually is; a still-"creating" dedupe hit means
    // another launch is in flight — the client follows its sessionId stream.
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

// Create a brand-new session: persist a "creating" row, bring the compose
// project up while streaming progress, then promote it to "running".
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

    // Persist the session as "creating" up front so it shows in the sidebar
    // immediately (with a spinner) while images pull and containers come up,
    // rather than only appearing once everything is ready.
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
    progress.addChannel(sessionId); // mirror progress to the durable sessionId stream
    progress.emit({
        kind: "progress",
        phase: "pulling",
        message: "Preparing session…",
    });

    // Start all services via docker compose, streaming the raw pull/extract/
    // start output (terminal-style) plus coarse phase messages to the user.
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

    // Flip the session to running with its real containers + published ports.
    await markSessionRunning(sessionId, containers, exposedPorts);

    // Track the launch for the teacher's class view (students only).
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

    // Optional client-supplied launchId: the browser opens an SSE on it first,
    // then POSTs here so we can stream coarse progress while containers come up.
    const body = (await c.req.json().catch(() => null)) as {
        slug?: string;
        launchId?: string;
    } | null;
    if (!body?.slug) return c.json({ error: "slug is required" }, 400);
    const { slug, launchId } = body;

    sessionLog.info({ slug, userId: user.id, launchId }, "POST /api/sessions");

    // An unpublished tutorial is only launchable by staff — which is exactly how
    // they test one before publishing it.
    if (isDraftTutorial(slug) && !canTeach(user)) {
        return c.json({ error: "Tutorial not available" }, 403);
    }

    // Class students may only launch tutorials in their active class (and the
    // launch is tracked). Registered users/teachers/admins can launch anything.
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

        // Past this point we are about to create a new set of containers, so the
        // quota applies. Resuming above is deliberately exempt — it creates
        // nothing, and blocking it would strand a user at their limit with no way
        // back into a tutorial they already have open.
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

// --- WebSocket route for terminal sessions ---

// Browsers attach cookies to cross-site WebSocket handshakes, so the Origin
// header must be vetted explicitly (CORS does not apply to WS). Same-origin
// and allow-listed origins pass; requests without an Origin (non-browser
// clients) are allowed through to the cookie auth check below.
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
        const target = resolveTerminalTarget(session, c.req.query("service"));
        // Stable per-terminal id. Base tabs fall back to the service name so they
        // reattach naturally across reloads; extra shells supply a uuid.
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
                // A container whose entrypoint died still has a container ID, so
                // the attach below fails, closes 1011, and the client retries ten
                // times over a minute and then gives up with no explanation. That
                // is the whole visible symptom of a compose file that is missing a
                // capability. Check first and say so instead: WS_CONTAINER_DEAD is
                // terminal, and the client prints the reason into the terminal.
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
                    // 1011, not 1000: a docker hiccup here is transient, and the
                    // client only stops retrying on 1000. Closing without a code
                    // used to end the terminal permanently on a momentary failure.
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
                // Detach only — the exec deliberately outlives this socket so a
                // reconnect or reload resumes the same shell.
                if (term) detachClient(term, ws);
                releaseSession(sessionId);
            },
        };
    }),
);

// Admin-only exec into an arbitrary demoer session container (from the status
// page). Unlike /ws/session this targets a container by ID directly and doesn't
// touch session lifecycle — it's a read/debug shell, not a tutorial terminal.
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
        // Reject anything that isn't one of our session containers.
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

// The container + shell a terminal should attach to: the requested service if
// it exists, otherwise the tutorial's primary service.
function resolveTerminalTarget(
    session: PendingSession,
    requestedService: string | undefined,
): { service: string; containerId: string | undefined; shell: string; user: string; workdir: string } {
    // Only honor the requested service if it's terminal-attachable (present in
    // shells). Services with demoer.exec=false are absent here, so a hand-crafted
    // request for one falls back to the primary instead of exec'ing into it.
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

// Intercept a JSON resize control message ({"type":"resize",cols,rows}).
// Returns true when the message was a resize (valid or not) and must not be
// forwarded to the shell; anything else is raw terminal input.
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

// --- Static frontend (production build) ---
// Serve the built SPA from the frontend dist dir. All /api and /ws routes above
// take precedence; anything else falls through to a static asset, with an
// index.html fallback so client-side (TanStack) routes resolve on hard reload.
// Resolve relative to this module so it works regardless of the launch cwd.
// This module is either backend/index.ts (run from source) or the bundle at
// backend/dist/index.js, so the repo's frontend/dist is one or two levels up.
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

// Bind the port and wire up the background sweeps, WS heartbeat, upgrade handler
// and graceful shutdown. Invoked from main() once boot reconciliation is done.
function startServer() {
    const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
        logger.info({ port: info.port, address: info.address }, "Backend running");
    });

    // Background sweep: auto-end expired classes (also runs once on boot).
    void sweepExpiredClasses().catch((err) =>
        logger.error({ err }, "initial class sweep failed"),
    );
    const classSweepTimer = setInterval(
        sweepExpiredClasses,
        CLASS_SWEEP_INTERVAL_MS,
    );

    // Background sweep: pause idle sessions, then stop long-idle suspended ones.
    const idleSweepTimer = setInterval(() => {
        idleSweep().catch((err) => logger.error({ err }, "idle sweep failed"));
    }, IDLE_SWEEP_INTERVAL_MS);

    // Drop authoring peers whose tab closed without saying goodbye.
    const presenceSweepTimer = startPresenceSweeper();

    // WebSocket heartbeat. Now that execs outlive their socket, a dead-but-undetected
    // client would otherwise hold the session's refCount above zero forever and the
    // idle sweep would never pause it (sessions.ts skips refCount > 0). TCP alone can
    // take hours to notice a vanished peer, so ping and reap unanswered sockets.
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
        clearInterval(presenceSweepTimer);
        clearInterval(wsHeartbeatTimer);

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
}

// Apply pending migrations from MIGRATIONS_DIR (the drizzle migrations folder,
// shipped in the image). Exposed as `demoer migrate` and run by the container
// entrypoint before the server boots.
function runMigrations(): void {
    const migrationsFolder = process.env.MIGRATIONS_DIR || "./db/migrations";
    migrate(db, { migrationsFolder });
    logger.info({ migrationsFolder }, "migrations applied");
}

// `demoer import-content`: copy tutorials from CONTENT_DIR into the database so
// they can be edited in the app. Deliberately a separate command rather than
// part of `migrate` — migrate runs from ExecStartPre on every restart, where
// walking a content tree (one of the shipped examples is 137 MB) and silently
// overwriting in-app edits would both be surprises.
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

// Tell the operator that content exists which the app cannot edit yet. Silent
// when there is nothing to say.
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

// Boot sequence.
async function main(): Promise<void> {
    // `demoer migrate`: apply migrations and exit without starting the server.
    if (process.argv[2] === "migrate") {
        runMigrations();
        return;
    }

    // `demoer import-content`: import and exit without starting the server.
    if (process.argv[2] === "import-content") {
        process.exitCode = runImportContent(process.argv.slice(3));
        return;
    }

    // `demoer create-admin <email>` / `demoer reset-link <email>`: print a
    // one-time set-password link and exit.
    if (process.argv[2] === "create-admin") {
        process.exitCode = await runCreateAdmin(process.argv.slice(3));
        return;
    }
    if (process.argv[2] === "reset-link") {
        process.exitCode = await runResetLink(process.argv.slice(3));
        return;
    }

    // Opt-in import for deployments with no interactive step (the Docker image).
    // Never overwrites: an operator's in-app edits outrank whatever is on disk.
    if (process.env.DEMOER_AUTO_IMPORT_CONTENT === "true") {
        const results = importContent({});
        const n = results.filter((r) => r.action === "imported").length;
        if (n > 0) logger.info({ count: n }, "auto-imported tutorials from the content directory");
    }

    warnAboutUnimportedContent();

    // Rehydrate durable sessions from the DB and reconcile against Docker (rebuild
    // in-memory runtimes, keep paused/stopped containers, reap true orphans) before
    // serving, so the first requests don't race an unpopulated session map.
    await rehydrateSessions().catch((err) =>
        logger.error({ err }, "session rehydrate failed"),
    );
    // Close tutorial-history rows whose live session didn't survive the restart.
    await closeStaleOpenTutorialSessions().catch((err) =>
        logger.error({ err }, "startup tutorial reconcile failed"),
    );

    startServer();

    // After the listener is up, so the link it prints is the last thing in the
    // startup log and already works.
    await bootstrapAdmin().catch((err) =>
        logger.error({ err }, "admin bootstrap failed"),
    );
}

main().catch((err) => {
    logger.error({ err }, "fatal startup error");
    process.exit(1);
});
