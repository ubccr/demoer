import { defineConfig, loadEnv } from "vite";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import tsConfigPaths from "vite-tsconfig-paths";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

// The env file is in the repo root. Only VITE_-prefixed vars reach the browser.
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
        // The compose lint has one implementation, in the backend. It is safe to import here because that module imports nothing but types.
        "@shared/compose-lint": resolve(
          dirname(fileURLToPath(import.meta.url)),
          "../backend/compose-lint.ts",
        ),
        // Imported with `?raw`, so the guide is inlined at build time.
        "@docs": resolve(dirname(fileURLToPath(import.meta.url)), "../docs"),
      },
    },
    server: {
      port,
      // Both aliases resolve above this directory, and frontend/pnpm-workspace.yaml stops Vite's workspace-root search here, so dev builds 403 unless the repo root is allowed.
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
