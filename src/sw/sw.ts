import { errorMessage } from "../lib/error-message";
import { injectAfterHead } from "../lib/inject";
import { type GuestHttpCancel, type GuestHttpEvent, type GuestHttpRequest, header, type PageToWorker, type ShimMessage, type WsOpen } from "../lib/protocol";
import { browserResponseHeaders, forwardedRequestHeaders, sameOriginHeaders } from "../lib/proxy-headers";
import { packedDisk } from "./packed";

declare const self: ServiceWorkerGlobalScope;

const NULL_BODY = new Set([204, 205, 304]);
const SHIM = '<script src="/_demoer/ws-shim.js"></script>';

// A demo without an app registers this worker as /sw.js?no-app. It then serves only the disk, since no page would answer a request relayed to the app.
const HAS_APP = self.location.search !== "?no-app";

let hostId: string | null = null;

const isDemoer = (url: URL) => url.pathname.startsWith("/_demoer/") || url.pathname === "/sw.js";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("message", (event) => {
  const data = event.data as PageToWorker | WsOpen;
  if (data?.type === "version") event.ports[0].postMessage(__DEMOER_SW_VERSION__);
  if (data?.type === "claim") event.waitUntil(self.clients.claim());
  if (data?.type === "vm-host" && event.source && "id" in event.source) hostId = event.source.id;
  if (data?.type === "ws-open") event.waitUntil(openWebSocket(data, event.ports[0]));
});

async function openWebSocket(open: WsOpen, port: MessagePort) {
  const host = await hostClient();
  if (!host) return port.postMessage({ type: "close", code: 1006, error: true, reason: "the machine is not running" } satisfies ShimMessage);
  host.postMessage(open, [port]);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (/^\/_demoer\/images\/[^/]+\/disk\.img$/.test(url.pathname)) return event.respondWith(packedDisk(req));
  // WebKit bypasses its HTTP cache for requests a service worker leaves unanswered, so every boot would download the disk images again.
  if (/^\/_demoer\/(images|assets)\//.test(url.pathname)) return event.respondWith(fetch(req));
  if (isDemoer(url) || !HAS_APP) return;
  if (req.mode === "navigate") return event.respondWith(navigate(req).catch(failed(req)));
  if (event.clientId && event.clientId === hostId) return;
  event.respondWith(route(event).catch(failed(req)));
});

// A rejected respondWith shows the browser's own network error page, which explains nothing.
const failed = (req: Request) => (err: unknown) => {
  const message = `Demoer's service worker could not relay this request: ${errorMessage(err)}`;
  if (req.mode !== "navigate") return new Response(message, { status: 502, headers: { "content-type": "text/plain" } });
  return page(502, "The request failed", `<p>${escapeHtml(message)}</p><p>Reload the page to try again.</p>`);
};

// Only a top-level navigation falls back to the demo page: a frame that did would show the demo inside itself.
async function navigate(req: Request) {
  if (req.destination === "document" && !(await hostClient())) return Response.redirect("/_demoer/", 302);
  return relay(req);
}

// The app's pages (the Site tab's frame, or a tab of their own) go to the VM; the demo page, its kernel worker and Vite's dev modules load from the web server.
async function route(event: FetchEvent) {
  const client = event.clientId ? await self.clients.get(event.clientId) : undefined;
  if (client?.type === "window" && !isDemoer(new URL(client.url))) return relay(event.request);
  return fetch(event.request);
}

async function hostClient() {
  const byId = hostId ? await self.clients.get(hostId) : undefined;
  if (byId) return byId;
  // The worker forgets hostId when the browser restarts it, and a hard-reloaded demo page is not controlled by it.
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.find((c) => isDemoer(new URL(c.url)));
}

async function relay(req: Request): Promise<Response> {
  const host = await hostClient();
  if (!host) {
    if (req.mode !== "navigate") return new Response("The machine is not running.", { status: 502 });
    return page(
      502,
      "The machine is not running",
      '<p>The app runs in a Linux machine inside the demo tab, and no demo tab is open.</p><p><a href="/_demoer/">Open the demo</a>, then reload this page.</p>',
    );
  }

  const url = new URL(req.url);
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
  const headers = [...forwardedRequestHeaders(req.headers), ...sameOriginHeaders(req, self.location.origin)];
  const request: GuestHttpRequest = { type: "guest-http", method: req.method, path: url.pathname + url.search, headers, body };
  const channel = new MessageChannel();
  const events = channel.port1;
  host.postMessage(request, [channel.port2, ...(body ? [body] : [])]);

  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const bodyStream = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller;
    },
    cancel: () => {
      events.postMessage({ type: "cancel" } satisfies GuestHttpCancel);
      events.close();
    },
  });
  const head = await new Promise<Extract<GuestHttpEvent, { type: "head" | "error" }>>((resolve) => {
    events.onmessage = ({ data: event }: MessageEvent<GuestHttpEvent>) => {
      if (event.type === "head") resolve(event);
      else if (event.type === "data") stream.enqueue(event.chunk);
      else if (event.type === "end") {
        stream.close();
        events.close();
      } else {
        resolve(event);
        stream.error(new Error(event.message));
        events.close();
      }
    };
  });

  if (head.type === "error" || head.status < 200 || head.status > 599) {
    const message = head.type === "error" ? head.message : `The app answered with status ${head.status}, which a page cannot be given.`;
    if (req.mode !== "navigate") return new Response(message, { status: 502, headers: { "content-type": "text/plain" } });
    return page(
      503,
      "Waiting for the app",
      `<p>The machine is running, but the app is not answering yet. This page retries every second.</p><p style="color:#71717a;font-size:.875rem">${escapeHtml(message)}</p>`,
      true,
    );
  }

  let out: ReadableStream<Uint8Array> | null = bodyStream;
  if (NULL_BODY.has(head.status) || req.method === "HEAD") {
    await bodyStream.cancel();
    out = null;
  } else {
    const encoding = header(head.headers, "content-encoding")?.toLowerCase();
    if (encoding === "gzip" || encoding === "deflate") out = out.pipeThrough(new DecompressionStream(encoding) as unknown as TransformStream<Uint8Array, Uint8Array>);
    // The shim goes first in <head> so the page's own scripts construct its WebSocket.
    if (req.mode === "navigate" && header(head.headers, "content-type")?.startsWith("text/html")) out = out.pipeThrough(injectAfterHead(SHIM));
  }
  return new Response(out, { status: head.status, statusText: head.statusText, headers: browserResponseHeaders(head.headers) });
}

function page(status: number, title: string, body: string, refresh = false) {
  const html = `<!doctype html><meta charset="utf-8">${refresh ? '<meta http-equiv="refresh" content="1">' : ""}<title>${title}</title>
<body style="font:16px/1.5 system-ui,sans-serif;color:#18181b;background:#fafafa;max-width:34rem;margin:15vh auto;padding:0 1.5rem"><h1 style="font-size:1.25rem">${title}</h1>${body}</body>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8" } });
}

const escapeHtml = (s: string) => s.replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;"));
