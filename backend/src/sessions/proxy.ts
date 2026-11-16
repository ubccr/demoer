import type { Context, Next } from "hono";
import * as net from "node:net";
import * as tls from "node:tls";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { Agent } from "undici";
import { getSession, getSessionByShortId, getSessionStatus } from "./sessions.js";
import { getContainerHostPort } from "./docker.js";
import { proxyLog as log } from "../debug.js";
import type { ResolvedTarget } from "../types.js";

export const PROXY_HOST_ENABLED = process.env.PROXY_HOST_ENABLED === "true";
// Trim and lowercase: a trailing CR from a Windows .env or mixed case would silently break host matching.
export const PROXY_HOST_DOMAIN = (process.env.PROXY_HOST_DOMAIN || "localhost")
  .trim()
  .toLowerCase();

// Skips certificate validation: tutorial services use self-signed certs.
const tlsAgent = new Agent({ connect: { rejectUnauthorized: false } });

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
  const session = getSession(sessionId);
  if (!session) return { error: "Session not found", status: 404 };

  // Only a running session has valid host ports. Serving a paused or stopped one from cache is how a recycled port routes one user into another's container.
  const status = getSessionStatus(sessionId);
  if (status !== "running") {
    return {
      error: `Session is ${status ?? "unavailable"} — open the tutorial to resume it`,
      status: 503,
    };
  }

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

  const cacheKey = `${service}:${containerPort}`;
  let hostPort = session.portCache.get(cacheKey);
  if (!hostPort) {
    hostPort =
      (await getContainerHostPort(containerId, containerPort)) ?? undefined;
    if (!hostPort)
      return {
        error: `Port ${containerPort} is not published on service "${service}". Use ports: ["0:${containerPort}"] in docker-compose.yml.`,
        status: 502,
      };
    session.portCache.set(cacheKey, hostPort);
  }

  const known = session.protocolCache.get(cacheKey);
  const protocol = known ?? "http";

  log.trace(
    { sessionId, service, containerId, containerPort, hostPort, protocol },
    "host proxy: resolved upstream",
  );

  return {
    host: "127.0.0.1",
    port: hostPort,
    path: restPath || "/",
    protocol,
    protocolKnown: known !== undefined,
    rememberProtocol: (p) => session.protocolCache.set(cacheKey, p),
  };
}

// Deliberately narrow: a bare connection reset is not a TLS signal (containers reset while starting), and treating it as one poisoned the cached protocol.
function isTlsError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  return (
    msg.includes("ERR_SSL") ||
    msg.includes("wrong version number") ||
    msg.includes("SELF_SIGNED_CERT") ||
    msg.includes("DEPTH_ZERO_SELF_SIGNED_CERT") ||
    msg.includes("UNABLE_TO_VERIFY_LEAF_SIGNATURE") ||
    msg.includes("CERT_")
  );
}

// A handshake reset is ambiguous, so retry on it only when the target's protocol was never established.
function isAmbiguousHandshakeError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  return (
    msg.includes("ECONNRESET") ||
    msg.includes("closed before") ||
    msg.includes("other side closed")
  );
}

/** nginx answers plain HTTP on an HTTPS port with a 400, not a connection error. Consumes the body, so call only when discarding the response. */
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

function flipProtocol(target: ResolvedTarget): void {
  target.protocol = target.protocol === "http" ? "https" : "http";
  target.rememberProtocol(target.protocol);
}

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

/** Flips http↔https once on a protocol mismatch. A request with a body cannot be retried, because the first attempt consumed its stream. */
async function fetchUpstreamWithProtocolFallback(
  target: ResolvedTarget,
  method: string,
  headers: Headers,
  body: ReadableStream<Uint8Array> | null,
  query: string,
): Promise<Response> {
  const canRetry = body === null;
  try {
    const upstream = await proxyFetch(target, method, headers, body, query);
    if (
      canRetry &&
      target.protocol === "http" &&
      (await isHttpToHttpsMismatch(upstream))
    ) {
      log.info({ target }, "upstream wants HTTPS, retrying");
      flipProtocol(target);
      return proxyFetch(target, method, headers, body, query);
    }
    return upstream;
  } catch (err) {
    const worthFlipping =
      isTlsError(err) ||
      (!target.protocolKnown && isAmbiguousHandshakeError(err));
    if (!canRetry || !worthFlipping) throw err;
    flipProtocol(target);
    log.info(
      { target, to: target.protocol },
      "host proxy protocol flip, retrying",
    );
    return proxyFetch(target, method, headers, body, query);
  }
}

const escapedDomain = PROXY_HOST_DOMAIN.replace(/\./g, "\\.");
const HOST_RE = new RegExp(
  `^(.+)-(\\d+)-([a-f0-9]{12})\\.${escapedDomain}$`,
  "i",
);

function parseProxyHost(
  host: string,
): { service: string; portStr: string; shortId: string } | null {
  // Lowercase: the short-id lookup compares against lowercase hex, so a mixed-case Host would 404.
  const hostname = (host.split(":")[0] ?? "").toLowerCase();
  const match = hostname.match(HOST_RE);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return { service: match[1], portStr: match[2], shortId: match[3] };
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
      target.status as 400 | 404 | 502 | 503,
    );
  }

  const headers = new Headers(c.req.raw.headers);
  headers.set("host", `${target.host}:${target.port}`);
  headers.delete("connection");
  stripDemoerCredentials(headers);

  const body =
    c.req.method !== "GET" && c.req.method !== "HEAD" ? c.req.raw.body : null;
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
    const upstream = await fetchUpstreamWithProtocolFallback(
      target,
      c.req.method,
      headers,
      body,
      query,
    );
    return forwardResponse(upstream, (hostHeader ?? "").split(":")[0]!.toLowerCase());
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
  // Use the pathname only: an absolute-form target must not reach the container's request line, and pipeUpgrade appends the query itself (forwarding req.url whole duplicated it).
  const target = await resolveTarget(
    sessionId,
    parsed.service,
    parsed.portStr,
    requestPathname(req.url),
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

  // After the sockets are piped a retry is impossible: it would pipe the same client socket into a second upstream.
  let piped = false;
  const upstream = connectUpstream(target, (sock) => {
    piped = true;
    pipeUpgrade(sock, req, socket, head, target);
  });

  upstream.on("error", (err) => {
    const worthFlipping =
      isTlsError(err) ||
      (!target.protocolKnown && isAmbiguousHandshakeError(err));
    if (piped || !worthFlipping) {
      log.error({ err, piped }, "host proxy WS upstream error");
      socket.end();
      return;
    }
    // Protocol mismatch before any data flowed — flip http↔https and reconnect once.
    flipProtocol(target);
    log.info(
      { sessionId, service: parsed.service, to: target.protocol },
      "host WS protocol flip, retrying",
    );
    const retry = connectUpstream(target, (sock) => {
      piped = true;
      pipeUpgrade(sock, req, socket, head, target);
    });
    retry.on("error", (retryErr) => {
      log.error({ err: retryErr }, "host proxy WS retry upstream error");
      socket.end();
    });
  });

  socket.on("error", (err) => {
    log.error({ err }, "host proxy WS client socket error");
    upstream.end();
  });

  return true;
}

// Drop the Domain attribute: with `Domain=<parent>` the browser would send a container's cookie to the demoer app and to every other container.
function scopeSetCookies(source: Headers, out: Headers, proxyHost: string): void {
  const cookies = source.getSetCookie();
  if (cookies.length === 0) return;
  out.delete("set-cookie");

  for (const cookie of cookies) {
    const attrs = cookie.split(";");
    const kept = attrs.filter((attr, i) => {
      if (i === 0) return true; // the name=value pair
      const [rawName, ...rest] = attr.split("=");
      if ((rawName ?? "").trim().toLowerCase() !== "domain") return true;
      // Keep an explicit Domain only when it names this exact host; anything broader (or a different host) would escape the container's subdomain.
      const domain = rest.join("=").trim().toLowerCase().replace(/^\./, "");
      if (domain === proxyHost) return true;
      log.warn({ proxyHost, domain }, "dropped over-broad Set-Cookie Domain");
      return false;
    });
    out.append("set-cookie", kept.join(";"));
  }
}

function forwardResponse(upstream: Response, proxyHost: string): Response {
  const responseHeaders = new Headers(upstream.headers);
  responseHeaders.delete("transfer-encoding");
  scopeSetCookies(upstream.headers, responseHeaders, proxyHost);
  // undici decompresses the body but keeps Content-Encoding and the compressed Content-Length. Forwarding them desyncs the keepalive connection and corrupts the next request (random proxied 400s).
  if (responseHeaders.has("content-encoding")) {
    responseHeaders.delete("content-encoding");
    responseHeaders.delete("content-length");
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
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
