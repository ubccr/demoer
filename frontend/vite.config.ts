import { defineConfig, loadEnv } from "vite";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import tsConfigPaths from "vite-tsconfig-paths";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

// Env lives in the repo root (merged backend + frontend file), one level up
// from this config. Only VITE_-prefixed vars are exposed to the browser.
const envDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, "VITE_");
  const backendHost = env.VITE_BACKEND_HOST || "localhost:3001";
  const backendUrl = `http://${backendHost}`;
  const port = Number(env.VITE_PORT) || 3000;

  return {
    envDir,
    server: {
      port,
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
