import type { Context, Next } from "hono";
import { proxy } from "hono/proxy";
import * as net from "node:net";
import * as tls from "node:tls";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { Agent } from "undici";
import { getSessionByShortId } from "./sessions.js";
import { getContainerHostPort } from "./docker.js";
import { probeProtocol } from "./probe.js";
import { proxyLog as log } from "../debug.js";
import type { ResolvedTarget, Session } from "../types.js";

export const PROXY_HOST_ENABLED = process.env.PROXY_HOST_ENABLED === "true";
// Trim and lowercase: a trailing CR from a Windows .env or mixed case would silently break host matching.
export const PROXY_HOST_DOMAIN = (process.env.PROXY_HOST_DOMAIN || "localhost")
  .trim()
  .toLowerCase();

// Skips certificate validation: tutorial services use self-signed certs.
const tlsAgent = new Agent({ connect: { rejectUnauthorized: false } });

async function resolveTarget(
  sessionId: string,
  session: Session,
  service: string,
  portStr: string,
  restPath: string,
): Promise<ResolvedTarget | { error: string; status: 400 | 404 | 502 | 503 }> {
  // Only a running session has valid host ports. Serving a paused or stopped one from cache is how a recycled port routes one user into another's container.
  if (session.status !== "running") {
    return { error: `Session is ${session.status} — open the tutorial to resume it`, status: 503 };
  }

  const containerId = session.containers.get(service);
  if (!containerId) return { error: `Service "${service}" not found`, status: 404 };

  const containerPort = Number(portStr);
  if (!Number.isInteger(containerPort) || containerPort < 1 || containerPort > 65535) {
    return { error: "Invalid port", status: 400 };
  }

  const cacheKey = `${service}:${containerPort}`;
  let hostPort = session.portCache.get(cacheKey);
  if (!hostPort) {
    hostPort = (await getContainerHostPort(containerId, containerPort)) ?? undefined;
    if (!hostPort) {
      return {
        error: `Port ${containerPort} is not published on service "${service}". Use ports: ["0:${containerPort}"] in docker-compose.yml.`,
        status: 502,
      };
    }
    session.portCache.set(cacheKey, hostPort);
  }

  let protocol = session.protocolCache.get(cacheKey);
  if (!protocol) {
    const probed = await probeProtocol(hostPort);
    if (!probed) return { error: "Upstream unreachable", status: 502 };
    protocol = probed;
    session.protocolCache.set(cacheKey, protocol);
  }

  log.trace({ sessionId, service, containerPort, hostPort, protocol }, "host proxy: resolved upstream");
  return { host: "127.0.0.1", port: hostPort, path: restPath || "/", protocol };
}

const escapedDomain = PROXY_HOST_DOMAIN.replace(/\./g, "\\.");
const HOST_RE = new RegExp(
  `^(.+)-(\\d+)-([a-f0-9]{12})\\.${escapedDomain}$`,
  "i",
);

function parseProxyHost(
  host: string,
): { hostname: string; service: string; portStr: string; shortId: string } | null {
  // Lowercase: the short-id lookup compares against lowercase hex, so a mixed-case Host would 404.
  const hostname = (host.split(":")[0] ?? "").toLowerCase();
  const match = hostname.match(HOST_RE);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return { hostname, service: match[1], portStr: match[2], shortId: match[3] };
}

// better-auth's session cookies, in both the plain and __Secure- forms it uses depending on `useSecureCookies`.
const AUTH_COOKIE_RE = /^(__Secure-)?better-auth\./i;

// The learner has a root shell in the container, so anything forwarded is readable by them. Only demoer's cookies are dropped.
function stripDemoerCredentials(headers: Headers): void {
  headers.delete("authorization");

  const cookie = headers.get("cookie");
  if (!cookie) return;
  const kept = cookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part && !AUTH_COOKIE_RE.test(part.split("=")[0] ?? ""));
  if (kept.length > 0) headers.set("cookie", kept.join("; "));
  else headers.delete("cookie");
}

export async function hostProxyMiddleware(c: Context, next: Next) {
  const hostHeader = c.req.header("host");
  const parsed = hostHeader ? parseProxyHost(hostHeader) : null;

  // A non-matching host falls through to the SPA: the usual cause of "web UI instead of the container".
  log.trace({ host: hostHeader ?? null, path: c.req.path, matched: parsed }, "host proxy: request seen");
  if (!parsed) return next();

  const found = getSessionByShortId(parsed.shortId);
  if (!found) return c.json({ error: "Session not found" }, 404);

  const target = await resolveTarget(found.sessionId, found.session, parsed.service, parsed.portStr, c.req.path);
  if ("error" in target) {
    log.warn({ sessionId: found.sessionId, ...parsed, error: target.error }, "host proxy resolve failed");
    return c.json({ error: target.error }, target.status);
  }

  const headers = new Headers(c.req.raw.headers);
  headers.set("host", `${target.host}:${target.port}`);
  stripDemoerCredentials(headers);
  const url = `${target.protocol}://${target.host}:${target.port}${target.path}${new URL(c.req.url).search}`;

  try {
    // hono's proxy drops hop-by-hop headers and, because fetch decompresses the body, the Content-Encoding and Content-Length that no longer describe it.
    const upstream = await proxy(url, {
      raw: c.req.raw,
      headers,
      redirect: "manual",
      customFetch: (req) =>
        fetch(req, (target.protocol === "https" ? { dispatcher: tlsAgent } : {}) as RequestInit),
    });
    return scopeSetCookies(upstream, parsed.hostname);
  } catch (err) {
    log.error({ err, protocol: target.protocol }, "host proxy fetch failed");
    return c.json({ error: "Upstream unreachable" }, 502);
  }
}

// req.url may be absolute-form ("http://host/path"); parsing against a placeholder base handles both forms.
function parseRequestTarget(url: string | undefined): URL {
  return new URL(url || "/", "http://placeholder");
}

function requestPathname(url: string | undefined): string {
  return parseRequestTarget(url).pathname || "/";
}

/** Returns false when the host is not a proxy host, so the caller hands the upgrade to the terminal routes. */
export async function handleHostProxyUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): Promise<boolean> {
  const parsed = req.headers.host ? parseProxyHost(req.headers.host) : null;
  log.trace({ host: req.headers.host ?? null, url: req.url, matched: parsed }, "host proxy WS: upgrade seen");
  if (!parsed) return false;

  const refuse = (status: number, reason: string) =>
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);

  const found = getSessionByShortId(parsed.shortId);
  if (!found) {
    refuse(404, "Session not found");
    return true;
  }

  // The pathname only: an absolute-form target must not reach the container's request line, and pipeUpgrade appends the query itself.
  const target = await resolveTarget(found.sessionId, found.session, parsed.service, parsed.portStr, requestPathname(req.url));
  if ("error" in target) {
    log.warn({ sessionId: found.sessionId, ...parsed, error: target.error }, "host proxy WS resolve failed");
    refuse(target.status, target.error);
    return true;
  }

  const upstream = connectUpstream(target, (sock) => pipeUpgrade(sock, req, socket, head, target));
  upstream.on("error", (err) => {
    log.error({ err }, "host proxy WS upstream error");
    socket.end();
  });
  socket.on("error", (err) => {
    log.error({ err }, "host proxy WS client socket error");
    upstream.end();
  });
  return true;
}

// Drop the Domain attribute: with `Domain=<parent>` the browser would send a container's cookie to the demoer app and to every other container.
function scopeSetCookies(upstream: Response, proxyHost: string): Response {
  const cookies = upstream.headers.getSetCookie();
  if (cookies.length === 0) return upstream;
  upstream.headers.delete("set-cookie");

  for (const cookie of cookies) {
    const kept = cookie.split(";").filter((attr, i) => {
      if (i === 0) return true; // the name=value pair
      const [rawName, ...rest] = attr.split("=");
      if ((rawName ?? "").trim().toLowerCase() !== "domain") return true;
      // Keep an explicit Domain only when it names this exact host; anything broader would escape the container's subdomain.
      const domain = rest.join("=").trim().toLowerCase().replace(/^\./, "");
      if (domain === proxyHost) return true;
      log.warn({ proxyHost, domain }, "dropped over-broad Set-Cookie Domain");
      return false;
    });
    upstream.headers.append("set-cookie", kept.join(";"));
  }
  return upstream;
}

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
  // target.path is the pathname only (see requestPathname), so the query is appended exactly once here.
  const path = `${target.path}${parseRequestTarget(req.url).search}`;
  let reqLine = `${req.method} ${path} HTTP/1.1\r\n`;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const key = req.rawHeaders[i];
    const val = req.rawHeaders[i + 1];
    if (key === undefined || val === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === "host") {
      reqLine += `Host: ${target.host}:${target.port}\r\n`;
    } else if (lower === "authorization") {
      continue; // never hand demoer credentials to a tutorial container
    } else if (lower === "cookie") {
      const scrubbed = new Headers({ cookie: val });
      stripDemoerCredentials(scrubbed);
      const kept = scrubbed.get("cookie");
      if (kept) reqLine += `Cookie: ${kept}\r\n`;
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
