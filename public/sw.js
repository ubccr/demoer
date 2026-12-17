// Demoer's own files are under /_demoer/; every other path on this origin belongs to the app, answered by the VM through the demo page's tab.
const NULL_BODY = new Set([101, 204, 205, 304]);
const FORWARDED = ["accept", "accept-language", "authorization", "content-type", "if-none-match", "if-modified-since"];
// The browser drops Set-Cookie from a constructed Response, and the guest's cookies live in the demo page's CookieJar instead.
const DROPPED = ["set-cookie", "content-length", "transfer-encoding", "connection"];
const SHIM = '<script src="/_demoer/ws-shim.js"></script>';
// The page treats any worker that does not answer with this as stale and replaces it; it must match SW_VERSION in src/lib/proxy.ts.
const VERSION = "demoer-sw/1";

let hostId = null;

const isDemoer = (url) => url.pathname.startsWith("/_demoer/") || url.pathname === "/sw.js";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("message", (event) => {
  if (event.data?.type === "version") event.ports[0].postMessage(VERSION);
  if (event.data === "vm-host") hostId = event.source.id;
  if (event.data?.type === "ws-open") {
    event.waitUntil(
      hostClient().then((host) => {
        if (host) host.postMessage(event.data, event.ports);
        else event.ports[0].postMessage({ type: "close", code: 1006, error: true, reason: "the machine is not running" });
      }),
    );
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || isDemoer(url)) return;
  if (req.mode === "navigate") {
    event.respondWith(navigate(req));
    return;
  }
  if (event.clientId && event.clientId === hostId) return;
  event.respondWith(route(event));
});

// Only a top-level navigation falls back to the demo page: a frame that did would show the demo inside itself.
async function navigate(req) {
  if (req.destination === "document" && !(await hostClient())) return Response.redirect("/_demoer/", 302);
  return relay(req);
}

// The app's pages (the Site tab's frame, or a tab of their own) go to the VM; the demo page, its kernel worker and Vite's dev modules load from the web server.
async function route(event) {
  const client = event.clientId ? await self.clients.get(event.clientId) : null;
  if (client?.type === "window" && !isDemoer(new URL(client.url))) return relay(event.request);
  return fetch(event.request);
}

async function hostClient() {
  const byId = hostId && (await self.clients.get(hostId));
  if (byId) return byId;
  // The worker forgets hostId when the browser restarts it, and a hard-reloaded demo page is not controlled by it.
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.find((c) => isDemoer(new URL(c.url)));
}

async function relay(req) {
  const host = await hostClient();
  if (!host) {
    if (req.mode !== "navigate") return new Response("The machine is not running.", { status: 502 });
    return page(502, "The machine is not running", '<p>The app runs in a Linux machine inside the demo tab, and no demo tab is open.</p><p><a href="/_demoer/">Open the demo</a>, then reload this page.</p>');
  }

  const url = new URL(req.url);
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
  const headers = FORWARDED.flatMap((n) => (req.headers.has(n) ? [[n, req.headers.get(n)]] : []));
  const channel = new MessageChannel();
  const reply = new Promise((resolve) => (channel.port1.onmessage = (e) => resolve(e.data)));
  host.postMessage({ type: "guest-http", method: req.method, path: url.pathname + url.search, headers, body }, [channel.port2, ...(body ? [body] : [])]);
  const res = await reply;

  if (!res.ok) {
    if (req.mode !== "navigate") return new Response(res.error, { status: 502, headers: { "content-type": "text/plain" } });
    return page(503, "Waiting for the app", `<p>The machine is running, but the app is not answering yet. This page retries every second.</p><p style="color:#71717a;font-size:.875rem">${escape(res.error)}</p>`, true);
  }
  const outHeaders = res.headers.filter(([n]) => !DROPPED.includes(n));
  const type = res.headers.find(([n]) => n === "content-type")?.[1] ?? "";
  const outBody = req.mode === "navigate" && type.startsWith("text/html") ? withShim(res.body) : res.body;
  return new Response(NULL_BODY.has(res.status) ? null : outBody, { status: res.status, statusText: res.statusText, headers: outHeaders });
}

// The shim goes first in <head> so the page's own scripts construct its WebSocket.
function withShim(body) {
  const html = new TextDecoder().decode(body);
  const head = html.search(/<head[^>]*>/i);
  if (head < 0) return SHIM + html;
  const at = head + html.slice(head).indexOf(">") + 1;
  return html.slice(0, at) + SHIM + html.slice(at);
}

function page(status, title, body, refresh = false) {
  const html = `<!doctype html><meta charset="utf-8">${refresh ? '<meta http-equiv="refresh" content="1">' : ""}<title>${title}</title>
<body style="font:16px/1.5 system-ui,sans-serif;color:#18181b;background:#fafafa;max-width:34rem;margin:15vh auto;padding:0 1.5rem"><h1 style="font-size:1.25rem">${title}</h1>${body}</body>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8" } });
}

const escape = (s) => String(s).replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;"));
