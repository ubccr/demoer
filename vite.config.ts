import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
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

const SW_ENTRY = fileURLToPath(new URL("./src/sw/sw.ts", import.meta.url));
const SW_VERSION_PLACEHOLDER = "__DEMOER_SW_VERSION_PLACEHOLDER__";

/** Bundles src/sw/sw.ts into /sw.js, with a version that is a hash of its code, so the page can tell an outdated worker from the current one without a number to bump by hand. */
function serviceWorker(): Plugin {
  let code = "";
  let version = "";
  const bundle = async () => {
    const result = await Bun.build({ entrypoints: [SW_ENTRY], target: "browser", format: "iife", minify: true, define: { __DEMOER_SW_VERSION__: JSON.stringify(SW_VERSION_PLACEHOLDER) } });
    if (!result.success) throw new AggregateError(result.logs, "Building the service worker failed");
    const text = await result.outputs[0].text();
    version = `demoer-sw/${createHash("sha256").update(text).digest("hex").slice(0, 12)}`;
    code = text.replaceAll(SW_VERSION_PLACEHOLDER, version);
  };
  return {
    name: "demoer:service-worker",
    async config() {
      await bundle();
      return { define: { __DEMOER_SW_VERSION__: JSON.stringify(version) } };
    },
    configureServer(server) {
      // The page has the version built in, so a change to the worker restarts Vite to give the page the new one.
      server.watcher.on("change", async (file) => {
        if (!file.startsWith(path.dirname(path.dirname(SW_ENTRY)))) return;
        const before = version;
        await bundle().catch((err) => server.config.logger.error(String(err)));
        if (version !== before) server.restart();
      });
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] !== "/sw.js") return next();
        res.setHeader("Content-Type", "text/javascript");
        res.setHeader("Cache-Control", "no-cache");
        res.end(code);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "sw.js", source: code });
    },
  };
}

/** While developing the app, serves the demo named by DEMO (or the only one) as demoer serve does, with Vite answering for the app's code. */
function devDemo(): Plugin {
  let routes: import("./cli/lib/server").DemoRoutes | undefined;
  let server: ReturnType<typeof import("./cli/lib/server").serveRoutes> | undefined;
  return {
    name: "demoer:dev-demo",
    apply: "serve",
    async config() {
      const { resolveDemo } = await import("./cli/lib/demos");
      const { demoRoutes, serveRoutes } = await import("./cli/lib/server");
      routes = demoRoutes(resolveDemo(process.env.DEMO));
      server = serveRoutes(routes, { port: 0, hostname: "localhost" });
      const target = server.url.origin;
      return { server: { proxy: { "/_demoer/live": target, "/_demoer/content/": target, "/_demoer/images/": target } } };
    },
    configureServer(vite) {
      vite.httpServer?.on("close", () => {
        routes?.close();
        server?.stop(true);
      });
    },
    transformIndexHtml: {
      order: "pre",
      handler: (html, ctx) => (routes && ctx.path === "/_demoer/index.html" ? routes.page(html).html : html),
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker(), devDemo(), precompress()],
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
  // Pre-bundling rewrites unkernel's new URL(..., import.meta.url) asset and worker paths, so the kernel cannot find them.
  optimizeDeps: { exclude: ["unkernel"] },
  server: { port: 5173, strictPort: true },
  build: {
    // No demo is built in: demoer build and serve put one into the page.
    outDir: ".demoer/app",
    emptyOutDir: true,
    assetsDir: "_demoer/assets",
    // unkernel's own JavaScript is about 1.7 MB and the page cannot boot without it, so splitting would not help.
    chunkSizeWarningLimit: 2500,
    rolldownOptions: { input: ["index.html", "_demoer/index.html"] },
  },
});
