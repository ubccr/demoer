import { STATUS_CODES } from "node:http";
import { serve } from "@hono/node-server";
import { app, wss } from "./app.js";
import { port, hostname } from "./config.js";
import { endClass, findExpiredActiveClasses } from "./classes.js";
import { logger, wsLog } from "./debug.js";
import { handleHostProxyUpgrade, PROXY_HOST_ENABLED } from "./sessions/proxy.js";
import { idleSweep } from "./sessions/sessions.js";
import { startPresenceSweeper } from "./tutorials/presence.js";

const CLASS_SWEEP_INTERVAL_MS = 30_000;
const IDLE_SWEEP_INTERVAL_MS = 60_000;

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

export function startServer() {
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
