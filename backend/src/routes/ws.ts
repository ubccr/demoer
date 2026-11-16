import type { Duplex } from "node:stream";
import type { createNodeWebSocket } from "@hono/node-ws";
import type { App } from "../http/context.js";
import { isAllowedOrigin } from "../config.js";
import { auth, isAdmin } from "../auth.js";
import { wsLog } from "../debug.js";
import { WS_CONTAINER_DEAD } from "../types.js";
import type { PendingSession } from "../types.js";
import {
    execSession,
    resizeExec,
    isContainerRunning,
    getDemoerContainerInfo,
} from "../sessions/docker.js";
import {
    acquireSession,
    releaseSession,
    getSessionOwner,
} from "../sessions/sessions.js";
import {
    getOrCreateTerminal,
    attachClient,
    detachClient,
    writeInput,
    type LiveTerminal,
} from "../sessions/terminals.js";

type UpgradeWebSocket = ReturnType<typeof createNodeWebSocket>["upgradeWebSocket"];

const WS_OPEN = 1;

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

export function registerWebSocketRoutes(app: App, upgradeWebSocket: UpgradeWebSocket): void {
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
}
