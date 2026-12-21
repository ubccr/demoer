import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { licensesText } from "./scripts/licenses";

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
        if (!/\.(html|js|mjs|css|wasm|svg|json|txt)$/.test(file)) continue;
        const raw = fs.readFileSync(path.join(outDir, file));
        if (raw.length < 1024) continue;
        const gz = Bun.gzipSync(raw, { level: 9 });
        if (gz.length < raw.length) fs.writeFileSync(path.join(outDir, `${file}.gz`), gz);
      }
    },
  };
}

const SRC = fileURLToPath(new URL("./src", import.meta.url));
const SW_VERSION_PLACEHOLDER = "__DEMOER_SW_VERSION_PLACEHOLDER__";

async function bundleScript(entry: string, define?: Record<string, string>) {
  const result = await Bun.build({ entrypoints: [path.join(SRC, entry)], target: "browser", format: "iife", minify: true, define });
  if (!result.success) throw new AggregateError(result.logs, `Building ${entry} failed`);
  return result.outputs[0].text();
}

/** Bundles the scripts that run outside the demo page: src/sw/sw.ts into /sw.js and src/ws-shim.ts into /_demoer/ws-shim.js. The worker's version is a hash of its code, so the page can tell an outdated worker from the current one without a number to bump by hand. */
function scripts(): Plugin {
  let version = "";
  let files = new Map<string, string>();
  const bundle = async () => {
    const worker = await bundleScript("sw/sw.ts", { __DEMOER_SW_VERSION__: JSON.stringify(SW_VERSION_PLACEHOLDER) });
    version = `demoer-sw/${Bun.CryptoHasher.hash("sha256", worker, "hex").slice(0, 12)}`;
    files = new Map([
      ["sw.js", worker.replaceAll(SW_VERSION_PLACEHOLDER, version)],
      ["_demoer/ws-shim.js", await bundleScript("ws-shim.ts")],
    ]);
  };
  return {
    name: "demoer:scripts",
    async config() {
      await bundle();
      return { define: { __DEMOER_SW_VERSION__: JSON.stringify(version) } };
    },
    configureServer(server) {
      // The page has the version built in, so a change to the worker restarts Vite to give the page the new one.
      server.watcher.on("change", async (file) => {
        if (!file.startsWith(SRC)) return;
        const before = version;
        await bundle().catch((err) => server.config.logger.error(String(err)));
        if (version !== before) server.restart();
      });
      server.middlewares.use((req, res, next) => {
        const code = files.get((req.url ?? "").split("?")[0].slice(1));
        if (code === undefined) return next();
        res.setHeader("Content-Type", "text/javascript");
        res.setHeader("Cache-Control", "no-cache");
        res.end(code);
      });
    },
    generateBundle() {
      for (const [fileName, source] of files) this.emitFile({ type: "asset", fileName, source });
    },
  };
}

function licenses(): Plugin {
  return {
    name: "demoer:licenses",
    apply: "build",
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: "_demoer/licenses.txt", source: await licensesText() });
    },
  };
}

/** While developing the app, serves the demo named by DEMO (or the only one) as demoer serve does, with Vite answering for the app's code. */
function devDemo(): Plugin {
  let live: import("./cli/lib/server").DemoRoutes | undefined;
  let server: ReturnType<typeof import("./cli/lib/server").serveRoutes> | undefined;
  return {
    name: "demoer:dev-demo",
    apply: "serve",
    async config() {
      const { resolveDemo } = await import("./cli/lib/demos");
      const { demoRoutes, serveRoutes } = await import("./cli/lib/server");
      live = demoRoutes(resolveDemo(process.env.DEMO));
      server = serveRoutes(live, { port: 0, hostname: "localhost" });
      const target = server.url.origin;
      return { server: { proxy: { "/_demoer/live": target, "/_demoer/content/": target, "/_demoer/images/": target } } };
    },
    configureServer(vite) {
      vite.httpServer?.on("close", () => {
        live?.close();
        server?.stop(true);
      });
    },
    transformIndexHtml: {
      order: "pre",
      handler: (html, ctx) => (live && ctx.path === "/_demoer/index.html" ? live.page(html).html : html),
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), scripts(), licenses(), devDemo(), precompress()],
  resolve: { alias: { "~": SRC } },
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
