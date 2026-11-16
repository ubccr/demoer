import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import tsConfigPaths from "vite-tsconfig-paths";
import viteReact from "@vitejs/plugin-react";

// Separate from vite.config.ts on purpose: that config runs the TanStack Router plugin, which regenerates routeTree.gen.ts as a side effect.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")

export default defineConfig({
  plugins: [tsConfigPaths({ projects: ["./tsconfig.json"] }), viteReact()],
  // Without this, `?raw` imports of the docs are refused with "Denied ID" (see vite.config.ts).
  server: { fs: { allow: [repoRoot] } },
  resolve: {
    alias: {
      "@": resolve(dirname(fileURLToPath(import.meta.url)), "./src"),
      "~": resolve(dirname(fileURLToPath(import.meta.url)), "./src"),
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
