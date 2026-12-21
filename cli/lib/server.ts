import fs from "node:fs";
import path from "node:path";
import { escapeHtml, readContent, renderIndex } from "./content";
import { demoPaths, shown } from "./demos";
import { debianImage } from "./distro";
import { bundleFiles } from "./embedded";
import { isPageAsset } from "./pages";
import { imageState, staleMessage } from "./sources";

const notFound = () => new Response("Not found\n", { status: 404 });

/** A URL path decoded, or undefined for a malformed escape such as %E0, which decodeURIComponent throws on. */
function decodePath(pathname: string) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
}

/** Serves a file the way the nginx config does: an ETag from its modification time and size, which the machine's saved changes are tied to, and no caching without revalidation. */
export function fileResponse(req: Request, file: string) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return notFound();
  const etag = `"${Math.floor(stat.mtimeMs / 1000).toString(16)}-${stat.size.toString(16)}"`;
  const headers = { ETag: etag, "Last-Modified": stat.mtime.toUTCString(), "Cache-Control": "no-cache", "Accept-Ranges": "bytes" };
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  // Bun.serve answers Range and HEAD requests itself when the body is a file.
  return new Response(Bun.file(file), { headers });
}

const LIVE_SCRIPT = `<script>
(() => {
  let server;
  const live = new EventSource("/_demoer/live");
  live.addEventListener("hello", (e) => { if (server && server !== e.data) location.reload(); server = e.data; });
  live.addEventListener("content", (e) => dispatchEvent(new CustomEvent("demoer:content", { detail: JSON.parse(e.data) })));
  live.addEventListener("reload", () => location.reload());
})();
</script>`;

const errorPage = (message: string) =>
  `<!doctype html><meta charset="utf-8"><title>The demo has errors</title><body style="font: 14px/1.5 system-ui, sans-serif; max-width: 48rem; margin: 10vh auto; padding: 0 1.5rem"><h1>The demo has errors</h1><pre style="white-space: pre-wrap">${escapeHtml(message)}</pre><p>This page reloads when they are fixed.</p>${LIVE_SCRIPT}`;

export type DemoRoutes = ReturnType<typeof demoRoutes>;

/** A demo's own files while authoring: its page with the content in it, its page images and disk images, and /_demoer/live, which tells open pages when a file changes. */
export function demoRoutes(demo: string) {
  const paths = demoPaths(demo);
  const id = crypto.randomUUID();
  const clients = new Set<ReadableStreamDefaultController<string>>();
  const send = (event: string, data: string) => {
    for (const client of clients) client.enqueue(`event: ${event}\ndata: ${data}\n\n`);
  };

  let timer: Timer | undefined;
  const changed = new Set<string>();
  const isImage = (file: string) => file === "image" || file.startsWith(`image${path.sep}`);
  let staleShown = false;
  const notify = () => {
    const files = [...changed];
    changed.clear();
    if (files.includes(".demoer")) staleShown = false;
    if (files.some(isImage) && !staleShown) {
      const image = imageState(demo);
      if (image.state === "stale") console.log(`${shown(paths.disk)}: ${staleMessage(demo, image)}. Until then the page boots the old image.`);
      staleShown = image.state === "stale";
    }
    const reload = files.some((file) => file === "demo.json" || file === ".demoer");
    if (!reload && !files.some((file) => file.startsWith("pages"))) return;
    let content: ReturnType<typeof readContent>;
    try {
      content = readContent(demo);
    } catch (err) {
      return console.error(`${(err as Error).message}\nThe page updates once this is fixed.`);
    }
    if (reload) {
      console.log(`${files.includes(".demoer") ? "The disk image" : "demo.json"} changed: reloading the page.`);
      return send("reload", "");
    }
    send("content", JSON.stringify(content));
    console.log("Pages changed: updated the guide.");
  };
  const queue = (file: string) => {
    changed.add(file);
    clearTimeout(timer);
    timer = setTimeout(notify, 100);
  };

  fs.mkdirSync(path.dirname(paths.disk), { recursive: true });
  const watchers = [
    fs.watch(paths.dir, { recursive: true }, (_, file) => file && queue(file)),
    fs.watch(path.dirname(paths.disk), (_, file) => file === "disk.img" && queue(".demoer")),
  ];

  return {
    /** The app's page with the demo's content and the live-update script in it, or a page listing what stops the demo from being read. */
    page(appIndex: string) {
      try {
        return { ok: true, html: renderIndex(appIndex, readContent(demo), LIVE_SCRIPT) };
      } catch (err) {
        return { ok: false, html: errorPage((err as Error).message) };
      }
    },

    async handle(req: Request): Promise<Response | undefined> {
      const { pathname } = new URL(req.url);
      if (pathname === "/_demoer/live") {
        let self: ReadableStreamDefaultController<string>;
        const stream = new ReadableStream<string>({
          start(controller) {
            self = controller;
            clients.add(controller);
            controller.enqueue(`event: hello\ndata: ${id}\n\n`);
          },
          cancel: () => void clients.delete(self),
        });
        return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
      }
      if (pathname.startsWith("/_demoer/content/")) {
        const name = decodePath(pathname.slice("/_demoer/content/".length));
        return name !== undefined && isPageAsset(name) ? fileResponse(req, path.join(paths.pages, name)) : notFound();
      }
      if (pathname === "/_demoer/images/debian.erofs") return fileResponse(req, await debianImage());
      if (pathname === `/_demoer/images/${demo}/disk.img`) {
        if (!fs.existsSync(paths.disk)) console.error(`The page asked for the disk image, but ${shown(paths.disk)} is not built: run demoer image ${demo}.`);
        return fileResponse(req, paths.disk);
      }
      return undefined;
    },

    close() {
      clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
      for (const client of clients) client.close();
    },
  };
}

type Listen = { port: number; hostname: string };

/** Serves a demo's routes alone, for Vite to forward them to while the app is developed. */
export function serveRoutes(routes: DemoRoutes, listen: Listen) {
  return Bun.serve({ ...listen, idleTimeout: 0, fetch: async (req) => (await routes.handle(req)) ?? notFound() });
}

/** The prebuilt app's files, with the demo's routes in front of them. */
export function serveDemo(demo: string, listen: Listen) {
  const app = bundleFiles("app");
  const routes = demoRoutes(demo);
  return Bun.serve({
    ...listen,
    // Open pages hold /_demoer/live for as long as they stay open.
    idleTimeout: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/_demoer/" || pathname === "/_demoer/index.html") {
        const { ok, html } = routes.page(fs.readFileSync(app.get("_demoer/index.html")!, "utf8"));
        return new Response(html, { status: ok ? 200 : 500, headers: { "Content-Type": "text/html;charset=utf-8", "Cache-Control": "no-cache" } });
      }
      const answer = await routes.handle(req);
      if (answer) return answer;
      const file = app.get(pathname.slice(1)) ?? (pathname.startsWith("/_demoer/") ? undefined : app.get("index.html"));
      return file ? fileResponse(req, file) : notFound();
    },
  });
}

/** Answers from a built site as the nginx config does. */
function siteResponse(dir: string, req: Request) {
  const { pathname } = new URL(req.url);
  const decoded = decodePath(pathname);
  if (decoded === undefined) return notFound();
  // A URL path starts with /, so normalizing it resolves every .. inside dir.
  let file = path.join(dir, path.normalize(decoded));
  if (fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) file = path.join(file, "index.html");
  if (!fs.existsSync(file) && !pathname.startsWith("/_demoer/")) file = path.join(dir, "index.html");
  return fileResponse(req, file);
}

export function serveDir(dir: string, listen: Listen) {
  return Bun.serve({ ...listen, fetch: (req) => siteResponse(dir, req) });
}

/** Serves dist/ as the nginx config does: dist/<name>/ on hosts starting with <name>., and dist/index.html on any other. */
export function serveDist(dist: string, listen: Listen) {
  return Bun.serve({
    ...listen,
    fetch(req) {
      const { hostname, pathname } = new URL(req.url);
      const site = path.join(dist, hostname.split(".")[0]);
      if (fs.existsSync(path.join(site, "_demoer"))) return siteResponse(site, req);
      return pathname === "/" ? fileResponse(req, path.join(dist, "index.html")) : notFound();
    },
  });
}
