import type { Context, Next } from "hono";
import * as net from "node:net";
import * as tls from "node:tls";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { Agent } from "undici";
import { getActiveOrPendingSession, getSessionByShortId } from "./sessions.js";
import { getContainerHostPort } from "./docker.js";
import { proxyLog as log } from "./debug.js";
import type { ResolvedTarget } from "./types.js";

// --- Proxy configuration ---
export const PROXY_HOST_ENABLED = process.env.PROXY_HOST_ENABLED === "true";
// Trim + lowercase so a stray space / trailing CR (Windows .env line ending) or
// mixed case can't silently break host matching. Host headers are case-insensitive
// and never carry surrounding whitespace, so normalizing here is safe.
export const PROXY_HOST_DOMAIN = (process.env.PROXY_HOST_DOMAIN || "localhost")
    .trim()
    .toLowerCase();

// undici agent that skips TLS certificate validation (for self-signed certs)
const tlsAgent = new Agent({ connect: { rejectUnauthorized: false } });

// Tracks which targets need HTTPS: "host:port" → "http" | "https"
const protocolCache = new Map<string, "http" | "https">();

interface ProxyFetchOptions extends RequestInit {
    duplex?: "half";
    dispatcher?: import("undici").Dispatcher;
}

async function resolveTarget(
    sessionId: string,
    service: string,
    portStr: string,
    restPath: string,
): Promise<ResolvedTarget | { error: string; status: number }> {
    const session = getActiveOrPendingSession(sessionId);
    if (!session) return { error: "Session not found", status: 404 };

    const containerId = session.containers.get(service);
    if (!containerId)
        return { error: `Service "${service}" not found`, status: 404 };

    const containerPort = Number(portStr);
    if (
        !Number.isInteger(containerPort) ||
        containerPort < 1 ||
        containerPort > 65535
    ) {
        return { error: "Invalid port", status: 400 };
    }

    // Cache key: "service:containerPort"
    const cacheKey = `${service}:${containerPort}`;
    let hostPort = session.portCache.get(cacheKey);
    if (!hostPort) {
        hostPort =
            (await getContainerHostPort(containerId, containerPort)) ??
            undefined;
        if (!hostPort)
            return {
                error: `Port ${containerPort} is not published on service "${service}". Use ports: ["0:${containerPort}"] in docker-compose.yml.`,
                status: 502,
            };
        session.portCache.set(cacheKey, hostPort);
    }

    const hostKey = `127.0.0.1:${hostPort}`;
    const protocol = protocolCache.get(hostKey) ?? "http";

    log.trace(
        { sessionId, service, containerId, containerPort, hostPort, protocol },
        "host proxy: resolved upstream",
    );

    return {
        host: "127.0.0.1",
        port: hostPort,
        path: restPath || "/",
        protocol,
    };
}

function isTlsError(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    const msg = err.message;
    return (
        msg.includes("ECONNRESET") ||
        msg.includes("ERR_SSL") ||
        msg.includes("wrong version number") ||
        msg.includes("SELF_SIGNED_CERT") ||
        msg.includes("DEPTH_ZERO_SELF_SIGNED_CERT") ||
        msg.includes("UNABLE_TO_VERIFY_LEAF_SIGNATURE") ||
        msg.includes("CERT_") ||
        msg.includes("closed before") ||
        msg.includes("other side closed")
    );
}

/**
 * Detect when an HTTP request hits an HTTPS port.
 * Servers like nginx return 400 with a body like "The plain HTTP request was
 * sent to HTTPS port" instead of a connection-level error.
 * Consumes the response body to check — only call when you plan to discard it.
 */
async function isHttpToHttpsMismatch(res: Response): Promise<boolean> {
    if (res.status !== 400) return false;
    try {
        const text = await res.text();
        return (
            text.includes("HTTP request was sent to HTTPS port") ||
            text.includes("Speaking plain HTTP to an SSL-enabled server") ||
            text.includes("You're speaking plain HTTP to an SSL-enabled server")
        );
    } catch {
        return false;
    }
}

// --- HTTP proxy ---

async function proxyFetch(
    target: ResolvedTarget,
    method: string,
    headers: Headers,
    body: ReadableStream<Uint8Array> | null,
    query: string,
): Promise<Response> {
    const targetUrl = `${target.protocol}://${target.host}:${target.port}${target.path}${query}`;
    const fetchOpts: ProxyFetchOptions = {
        method,
        headers,
        body,
        redirect: "manual",
        duplex: "half",
        ...(target.protocol === "https" ? { dispatcher: tlsAgent } : {}),
    };

    return fetch(targetUrl, fetchOpts);
}

// --- Host-based proxy ---

const escapedDomain = PROXY_HOST_DOMAIN.replace(/\./g, "\\.");
const HOST_RE = new RegExp(
    `^(.+)-(\\d+)-([a-f0-9]{12})\\.${escapedDomain}$`,
    "i",
);

function parseProxyHost(
    host: string,
): { service: string; portStr: string; shortId: string } | null {
    const hostname = host.split(":")[0];
    const match = hostname.match(HOST_RE);
    if (!match) return null;
    return { service: match[1], portStr: match[2], shortId: match[3] };
}

export async function hostProxyMiddleware(c: Context, next: Next) {
    const hostHeader = c.req.header("host");
    const parsed = hostHeader ? parseProxyHost(hostHeader) : null;

    // Entry breadcrumb: confirms the middleware ran, what Host arrived, and
    // whether it matched <service>-<port>-<shortId>.<domain>. A non-matching host
    // falls through to the SPA — the usual "web UI instead of the container".
    log.trace(
        { host: hostHeader ?? null, path: c.req.path, matched: parsed },
        "host proxy: request seen",
    );

    if (!parsed) return next();

    const result = getSessionByShortId(parsed.shortId);
    if (!result) return c.json({ error: "Session not found" }, 404);

    const { sessionId } = result;
    const target = await resolveTarget(
        sessionId,
        parsed.service,
        parsed.portStr,
        c.req.path,
    );
    if ("error" in target) {
        log.warn(
            {
                sessionId,
                service: parsed.service,
                port: parsed.portStr,
                error: target.error,
            },
            "host proxy resolve failed",
        );
        return c.json(
            { error: target.error },
            target.status as 400 | 404 | 502,
        );
    }

    const headers = new Headers(c.req.raw.headers);
    headers.set("host", `${target.host}:${target.port}`);
    headers.delete("connection");

    const body =
        c.req.method !== "GET" && c.req.method !== "HEAD"
            ? c.req.raw.body
            : null;
    const query = new URL(c.req.url).search;

    log.debug(
        {
            sessionId,
            service: parsed.service,
            protocol: target.protocol,
            port: target.port,
        },
        "host-proxying HTTP request",
    );

    try {
        let upstream = await proxyFetch(
            target,
            c.req.method,
            headers,
            body,
            query,
        );

        if (
            target.protocol === "http" &&
            (await isHttpToHttpsMismatch(upstream))
        ) {
            log.info(
                { sessionId, service: parsed.service, port: target.port },
                "upstream wants HTTPS, retrying",
            );
            target.protocol = "https";
            protocolCache.set(`${target.host}:${target.port}`, "https");
            upstream = await proxyFetch(
                target,
                c.req.method,
                headers,
                body,
                query,
            );
        }

        return forwardResponse(upstream);
    } catch (err) {
        if (isTlsError(err)) {
            const newProto = target.protocol === "http" ? "https" : "http";
            log.info(
                {
                    sessionId,
                    service: parsed.service,
                    port: target.port,
                    from: target.protocol,
                    to: newProto,
                },
                "host proxy protocol flip, retrying",
            );
            target.protocol = newProto as "http" | "https";
            protocolCache.set(`${target.host}:${target.port}`, target.protocol);
            try {
                const upstream = await proxyFetch(
                    target,
                    c.req.method,
                    headers,
                    body,
                    query,
                );
                return forwardResponse(upstream);
            } catch (retryErr) {
                log.error(
                    { err: retryErr, protocol: target.protocol },
                    "host proxy retry failed",
                );
                return c.json({ error: "Upstream unreachable" }, 502);
            }
        }
        log.error(
            { err, protocol: target.protocol },
            "host proxy fetch failed",
        );
        return c.json({ error: "Upstream unreachable" }, 502);
    }
}

export async function handleHostProxyUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
): Promise<boolean> {
    const hostHeader = req.headers.host;
    const parsed = hostHeader ? parseProxyHost(hostHeader) : null;

    log.trace(
        { host: hostHeader ?? null, url: req.url, matched: parsed },
        "host proxy WS: upgrade seen",
    );

    // Not ours — let the regular hono-ws upgrade handler take it.
    if (!parsed) return false;

    const result = getSessionByShortId(parsed.shortId);
    if (!result) {
        socket.end(
            "HTTP/1.1 404 Session not found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
        return true;
    }

    const { sessionId } = result;
    const target = await resolveTarget(
        sessionId,
        parsed.service,
        parsed.portStr,
        req.url || "/",
    );

    if ("error" in target) {
        log.warn(
            {
                sessionId,
                service: parsed.service,
                port: parsed.portStr,
                error: target.error,
            },
            "host proxy WS resolve failed",
        );
        socket.end(
            `HTTP/1.1 ${target.status} ${target.error}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
        );
        return true;
    }

    log.debug(
        {
            sessionId,
            service: parsed.service,
            protocol: target.protocol,
            target: `${target.host}:${target.port}`,
        },
        "host-proxying WS upgrade",
    );

    const upstream = connectUpstream(target, (sock) => {
        pipeUpgrade(sock, req, socket, head, target);
    });

    upstream.on("error", (err) => {
        if (isTlsError(err)) {
            const newProto = target.protocol === "http" ? "https" : "http";
            log.info(
                {
                    sessionId,
                    service: parsed.service,
                    from: target.protocol,
                    to: newProto,
                },
                "host WS protocol flip, retrying",
            );
            target.protocol = newProto as "http" | "https";
            protocolCache.set(`${target.host}:${target.port}`, target.protocol);

            const retry = connectUpstream(target, (sock) => {
                pipeUpgrade(sock, req, socket, head, target);
            });
            retry.on("error", (retryErr) => {
                log.error(
                    { err: retryErr },
                    "host proxy WS retry upstream error",
                );
                socket.end();
            });
            return;
        }
        log.error({ err }, "host proxy WS upstream error");
        socket.end();
    });

    socket.on("error", (err) => {
        log.error({ err }, "host proxy WS client socket error");
        upstream.end();
    });

    return true;
}

function forwardResponse(upstream: Response): Response {
    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.delete("transfer-encoding");
    return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: responseHeaders,
    });
}

// --- WebSocket proxy (raw TCP upgrade) ---

function connectUpstream(
    target: ResolvedTarget,
    onReady: (sock: net.Socket | tls.TLSSocket) => void,
): net.Socket | tls.TLSSocket {
    if (target.protocol === "https") {
        const sock = tls.connect({
            host: target.host,
            port: target.port,
            rejectUnauthorized: false,
        });
        sock.on("secureConnect", () => onReady(sock));
        return sock;
    }
    const sock = net.connect(target.port, target.host);
    sock.on("connect", () => onReady(sock));
    return sock;
}

function pipeUpgrade(
    upstream: net.Socket | tls.TLSSocket,
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    target: ResolvedTarget,
) {
    const path = `${target.path}${new URL(req.url!, "http://localhost").search}`;
    let reqLine = `${req.method} ${path} HTTP/1.1\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i];
        const val = req.rawHeaders[i + 1];
        if (key.toLowerCase() === "host") {
            reqLine += `Host: ${target.host}:${target.port}\r\n`;
        } else {
            reqLine += `${key}: ${val}\r\n`;
        }
    }
    reqLine += "\r\n";
    upstream.write(reqLine);
    if (head.length > 0) upstream.write(head);

    upstream.pipe(socket);
    socket.pipe(upstream);
}
