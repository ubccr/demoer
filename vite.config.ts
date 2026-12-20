import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { defineConfig, type Plugin } from "vite";

// nginx compresses only text/html unless configured otherwise, and unkernel.wasm is 12 MiB raw against 4.5 MiB gzipped.
function precompress(): Plugin {
  let outDir = "";
  return {
    name: "demoer:precompress",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    writeBundle(_, bundle) {
      for (const file of Object.keys(bundle)) {
        if (!/\.(html|js|mjs|css|wasm|svg|json)$/.test(file)) continue;
        const raw = fs.readFileSync(path.join(outDir, file));
        if (raw.length < 1024) continue;
        const gz = zlib.gzipSync(raw, { level: 9 });
        if (gz.length < raw.length) fs.writeFileSync(path.join(outDir, `${file}.gz`), gz);
      }
    },
  };
}

/** While developing the app, serves the demo named by DEMO (or the only one) as demoer serve does, with Vite answering for the app's code. */
function devDemo(): Plugin {
  let routes: ReturnType<typeof import("./cli/lib/server").demoRoutes> | undefined;
  let content: typeof import("./cli/lib/content") | undefined;
  let live = "";
  let demo = "";
  return {
    name: "demoer:dev-demo",
    apply: "serve",
    async configureServer(server) {
      const { resolveDemo } = await import("./cli/lib/demos");
      const { demoRoutes, LIVE_SCRIPT } = await import("./cli/lib/server");
      live = LIVE_SCRIPT;
      content = await import("./cli/lib/content");
      demo = resolveDemo(process.env.DEMO);
      routes = demoRoutes(demo, { appIndex: () => "" });
      server.httpServer?.on("close", () => routes?.close());
      server.middlewares.use(async (req, res, next) => {
        if (req.url?.startsWith("/_demoer/index.html") || req.url === "/_demoer/" || !routes) return next();
        const response = await routes.handle(new Request(`http://localhost${req.url}`, { method: req.method, headers: req.headers as Record<string, string> }));
        if (!response) return next();
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (!response.body) return res.end();
        Readable.fromWeb(response.body as unknown as import("node:stream/web").ReadableStream).pipe(res);
      });
    },
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        if (!content || ctx.path !== "/_demoer/index.html") return html;
        return content.renderIndex(html, content.readContent(demo), live);
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), devDemo(), precompress()],
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
  // Pre-bundling rewrites unkernel's new URL(..., import.meta.url) asset and worker paths, so the kernel cannot find them.
  optimizeDeps: { exclude: ["unkernel"] },
  server: { port: 5173, strictPort: true },
  build: {
    // demoer build and demoer serve put a demo's content into this one build; the release embeds it in the binary.
    outDir: ".demoer/app",
    emptyOutDir: true,
    assetsDir: "_demoer/assets",
    // unkernel's own JavaScript is about 1.7 MB and the page cannot boot without it, so splitting would not help.
    chunkSizeWarningLimit: 2500,
    rolldownOptions: { input: ["index.html", "_demoer/index.html"] },
  },
});
