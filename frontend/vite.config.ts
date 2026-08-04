import { defineConfig, loadEnv } from "vite";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import tsConfigPaths from "vite-tsconfig-paths";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

// Env lives in the repo root (merged backend + frontend file), one level up
// from this config. Only VITE_-prefixed vars are exposed to the browser.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envDir = repoRoot;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, "VITE_");
  const backendHost = env.VITE_BACKEND_HOST || "localhost:3001";
  const backendUrl = `http://${backendHost}`;
  const port = Number(env.VITE_PORT) || 3000;

  return {
    envDir,
    resolve: {
      alias: {
        // The compose lint rules have one canonical implementation, in the
        // backend, so the editor's warnings and the server's rejections can
        // never disagree. It is safe to pull across the package boundary
        // because that module imports nothing but types — no fs, no YAML
        // parser — and reports findings as JSON paths rather than positions.
        "@shared/compose-lint": resolve(
          dirname(fileURLToPath(import.meta.url)),
          "../backend/compose-lint.ts",
        ),
        // The security guide is shown in-app, in a dialog the lint findings
        // deep-link into. Imported with `?raw` so the markdown is inlined at
        // build time: no fetch, no docs/ directory to ship, and the copy the
        // reader sees is always the copy the rules were written against.
        "@docs": resolve(dirname(fileURLToPath(import.meta.url)), "../docs"),
      },
    },
    server: {
      port,
      // Both aliases above resolve above this directory, and Vite refuses to
      // serve outside its workspace root. That root would normally be the repo,
      // but frontend/pnpm-workspace.yaml stops the search here — so dev builds
      // 403 on the shared lint rules and the guide unless the repo is named
      // explicitly. Production builds inline both and never hit this.
      fs: { allow: [repoRoot] },
      hmr: { path: "/__vite_hmr" },
      proxy: {
        "/api": { target: backendUrl },
        "/ws": { target: backendUrl, ws: true },
      },
    },
    plugins: [
      tailwindcss(),
      tanstackRouter({
        target: "react",
        autoCodeSplitting: true,
        routesDirectory: "./src/routes",
        generatedRouteTree: "./src/routeTree.gen.ts",
      }),
      tsConfigPaths({
        projects: ["./tsconfig.json"],
      }),
      viteReact(),
    ],
  };
});
