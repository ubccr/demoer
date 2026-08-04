import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import tsConfigPaths from "vite-tsconfig-paths";
import viteReact from "@vitejs/plugin-react";

// Deliberately separate from vite.config.ts rather than a `test` block inside
// it. The app config runs the TanStack Router plugin, which regenerates
// routeTree.gen.ts as a side effect — not something a test run should do. Tests
// import components directly, so only React and path aliases are needed.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")

export default defineConfig({
  plugins: [tsConfigPaths({ projects: ["./tsconfig.json"] }), viteReact()],
  // Mirrors vite.config.ts: both aliases below point above this directory, and
  // frontend/pnpm-workspace.yaml stops Vite's workspace-root search here. Without
  // this, `?raw` imports of the docs are refused with "Denied ID".
  server: { fs: { allow: [repoRoot] } },
  resolve: {
    alias: {
      "@": resolve(dirname(fileURLToPath(import.meta.url)), "./src"),
      "~": resolve(dirname(fileURLToPath(import.meta.url)), "./src"),
      // Mirrors vite.config.ts — see the comments there.
      "@shared/compose-lint": resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../backend/compose-lint.ts",
      ),
      "@docs": resolve(dirname(fileURLToPath(import.meta.url)), "../docs"),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
  },
});
