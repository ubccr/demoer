import { build } from "esbuild"

// Bundles the backend into a single CommonJS file for the Node SEA build.
//
// Run from the backend/ directory:  node esbuild.config.mjs <outfile>

// better-auth's kysely adapter ships dialects for bun:sqlite, node:sqlite and
// Cloudflare D1. They're pulled in only via `await import()` when the database is
// one of those types — demoer uses better-sqlite3 + drizzle, so they never load.
// Each statically imports a constant the installed kysely doesn't export, which
// is harmless at runtime (the branch is unreachable) but fails esbuild's static
// bundling. Replace them with empty modules so the unreachable stays unreachable.
const stubUnusedKyselyDialects = {
  name: "stub-unused-kysely-dialects",
  setup(b) {
    b.onResolve({ filter: /(bun|node|d1)-sqlite-dialect(-[A-Za-z0-9]+)?\.mjs$/ }, (args) => ({
      path: args.path,
      namespace: "kysely-dialect-stub",
    }))
    b.onLoad({ filter: /.*/, namespace: "kysely-dialect-stub" }, () => ({
      contents: "export {}",
      loader: "js",
    }))
  },
}

await build({
  entryPoints: ["index.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  outfile: process.argv[2] || "../sea-build/bundle.cjs",
  // Optional native addons each parent requires in a try/catch (or an unused
  // branch), then falls back to pure JS — left as bare require()s that throw at
  // runtime and are caught, so they never need to ship. See build-sea.sh.
  external: ["bindings", "cpu-features", "bufferutil", "utf-8-validate"],
  plugins: [stubUnusedKyselyDialects],
  // CommonJS has no import.meta; give it a valid value so the one `import.meta.url`
  // site (a FRONTEND_DIST fallback) doesn't evaluate to undefined at module load.
  // Packaged installs always set FRONTEND_DIST, so this fallback is never used.
  banner: { js: "const importMetaUrl = require('node:url').pathToFileURL(process.execPath).href;" },
  define: { "import.meta.url": "importMetaUrl" },
  logLevel: "info",
})
