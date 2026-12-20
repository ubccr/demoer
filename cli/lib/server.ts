import fs from "node:fs";
import path from "node:path";
import { readContent, renderIndex } from "./content";
import { demoPaths, shown } from "./demos";
import { debianImage } from "./distro";
import { bundleFiles } from "./embedded";
import { isPageImage } from "./pages";

/** Serves a file the way the nginx config does: an ETag from its modification time and size, which the machine's saved changes are tied to, no caching without revalidation, and byte ranges. */
export function fileResponse(req: Request, file: string, type = Bun.file(file).type) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return new Response("Not found\n", { status: 404 });
  const size = stat.size;
  const etag = `"${Math.floor(stat.mtimeMs / 1000).toString(16)}-${size.toString(16)}"`;
  const headers = new Headers({ ETag: etag, "Last-Modified": stat.mtime.toUTCString(), "Cache-Control": "no-cache", "Accept-Ranges": "bytes", "Content-Type": type });
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });

  let [start, end, status] = [0, size - 1, 200];
  const range = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    [start, end] = range[1] ? [Number(range[1]), range[2] ? Math.min(Number(range[2]), size - 1) : size - 1] : [Math.max(size - Number(range[2]), 0), size - 1];
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    status = 206;
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  }
  headers.set("Content-Length", String(end - start + 1));
  const body = req.method === "HEAD" ? null : status === 206 ? Bun.file(file).slice(start, end + 1) : Bun.file(file);
  return new Response(body, { status, headers });
}

export const LIVE_SCRIPT = `<script>
(() => {
  let server;
  const live = new EventSource("/_demoer/live");
  live.addEventListener("hello", (e) => { if (server && server !== e.data) location.reload(); server = e.data; });
  live.addEventListener("content", (e) => dispatchEvent(new CustomEvent("demoer:content", { detail: JSON.parse(e.data) })));
  live.addEventListener("reload", () => location.reload());
})();
</script>`;

/** The demo's own routes while authoring: its page with the content in it, its page images and disk images, and /_demoer/live, which tells open pages when a file changes. */
export function demoRoutes(demo: string, { appIndex }: { appIndex: () => string }) {
  const paths = demoPaths(demo);
  const id = crypto.randomUUID();
  const clients = new Set<ReadableStreamDefaultController<string>>();
  const send = (event: string, data: string) => {
    for (const client of clients) client.enqueue(`event: ${event}\ndata: ${data}\n\n`);
  };

  let timer: Timer | undefined;
  const changed = new Set<string>();
  const notify = () => {
    const files = [...changed];
    changed.clear();
    if (files.some((file) => file === "demo.json" || file.startsWith(".demoer"))) {
      console.log(`${files.includes("demo.json") ? "demo.json" : "The disk image"} changed: reloading the page.`);
      return send("reload", "");
    }
    if (!files.some((file) => file.startsWith("pages"))) return;
    try {
      send("content", JSON.stringify(readContent(demo)));
      console.log("Pages changed: updated the guide.");
    } catch (err) {
      console.error(`Could not read the demo: ${(err as Error).message}`);
    }
  };
  const queue = (file: string) => {
    changed.add(file);
    clearTimeout(timer);
    timer = setTimeout(notify, 100);
  };

  fs.mkdirSync(path.dirname(paths.disk), { recursive: true });
  const watchers = [
    fs.watch(paths.dir, { recursive: true }, (_, file) => file && !file.startsWith("image") && queue(file)),
    fs.watch(path.dirname(paths.disk), (_, file) => file === "disk.img" && queue(".demoer")),
  ];

  async function handle(req: Request): Promise<Response | undefined> {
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
    if (pathname === "/_demoer/" || pathname === "/_demoer/index.html") {
      return new Response(renderIndex(appIndex(), readContent(demo), LIVE_SCRIPT), { headers: { "Content-Type": "text/html;charset=utf-8", "Cache-Control": "no-cache" } });
    }
    if (pathname.startsWith("/_demoer/content/")) {
      const name = decodeURIComponent(pathname.slice("/_demoer/content/".length));
      return isPageImage(name) ? fileResponse(req, path.join(paths.pages, name)) : new Response("Not found\n", { status: 404 });
    }
    if (pathname === "/_demoer/images/debian.erofs") return fileResponse(req, await debianImage());
    if (pathname === `/_demoer/images/${demo}/disk.img`) {
      if (!fs.existsSync(paths.disk)) console.error(`The page asked for the disk image, but ${shown(paths.disk)} is not built: run demoer image ${demo}.`);
      return fileResponse(req, paths.disk);
    }
    return undefined;
  }

  return {
    handle,
    close() {
      clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
      for (const client of clients) client.close();
    },
  };
}

/** The prebuilt app's files, served with the demo's routes in front of them. */
export function serveDemo(demo: string, { port, hostname }: { port: number; hostname: string }) {
  const app = bundleFiles("app");
  const routes = demoRoutes(demo, { appIndex: () => fs.readFileSync(app.get("_demoer/index.html")!, "utf8") });
  return Bun.serve({
    port,
    hostname,
    // Open pages hold /_demoer/live for as long as they stay open.
    idleTimeout: 0,
    async fetch(req) {
      const answer = await routes.handle(req);
      if (answer) return answer;
      const { pathname } = new URL(req.url);
      const file = app.get(pathname.slice(1)) ?? (pathname.startsWith("/_demoer/") ? undefined : app.get("index.html"));
      return file ? fileResponse(req, file) : new Response("Not found\n", { status: 404 });
    },
  });
}

/** Serves a built site as the nginx config does, for a last look before deploying it. */
export function serveDir(dir: string, { port, hostname }: { port: number; hostname: string }) {
  return Bun.serve({
    port,
    hostname,
    fetch(req) {
      const { pathname } = new URL(req.url);
      // A URL path starts with /, so normalizing it resolves every .. inside dir.
      let file = path.join(dir, path.normalize(decodeURIComponent(pathname)));
      if (fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) file = path.join(file, "index.html");
      if (!fs.existsSync(file) && !pathname.startsWith("/_demoer/")) file = path.join(dir, "index.html");
      return fileResponse(req, file);
    },
  });
}
