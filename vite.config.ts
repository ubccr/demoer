import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { defineConfig, type Plugin } from "vite";

const demo = process.env.DEMO;
if (!demo) throw new Error("Run Vite through bun run dev, build or preview <demo>.");

const CHUNK = 1 << 20;
const ZERO = Buffer.alloc(CHUNK);

// Writes only the non-zero chunks, so the disk image keeps its holes and dist/ stays the size of its data rather than 4 GiB.
function copySparse(from: string, to: string) {
  const src = fs.openSync(from, "r");
  const dst = fs.openSync(to, "w");
  const buf = Buffer.alloc(CHUNK);
  const { size, atime, mtime } = fs.fstatSync(src);
  for (let pos = 0; pos < size; pos += CHUNK) {
    const n = fs.readSync(src, buf, 0, CHUNK, pos);
    if (!buf.subarray(0, n).equals(ZERO.subarray(0, n))) fs.writeSync(dst, buf, 0, n, pos);
  }
  fs.ftruncateSync(dst, size);
  fs.closeSync(src);
  fs.closeSync(dst);
  // nginx derives the ETag from the modification time, and visitors' saved changes are dropped when an image's ETag changes, so a rebuild must not give an unchanged image a new one.
  fs.utimesSync(to, atime, mtime);
}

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

// public/_demoer/images/ holds debian.erofs, shared by every demo, and a folder of disk images per demo.
function isOtherDemosImage(relative: string) {
  const [top, sub, folder, ...rest] = relative.split(path.sep);
  return top === "_demoer" && sub === "images" && rest.length > 0 && folder !== demo;
}

function copyPublic(): Plugin {
  let publicDir = "";
  let outDir = "";
  return {
    name: "demoer:copy-public",
    apply: "build",
    configResolved(config) {
      publicDir = config.publicDir;
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      for (const entry of fs.readdirSync(publicDir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const from = path.join(entry.parentPath, entry.name);
        const relative = path.relative(publicDir, from);
        if (isOtherDemosImage(relative)) continue;
        const to = path.join(outDir, relative);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        copySparse(from, to);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), copyPublic(), precompress()],
  resolve: {
    alias: {
      "~": fileURLToPath(new URL("./src", import.meta.url)),
      "@demo": fileURLToPath(new URL(`./demos/${demo}`, import.meta.url)),
    },
  },
  define: { __DEMO__: JSON.stringify(demo) },
  // Pre-bundling rewrites unkernel's new URL(..., import.meta.url) asset and worker paths, so the kernel cannot find them.
  optimizeDeps: { exclude: ["unkernel"] },
  server: { port: 5173, strictPort: true },
  build: {
    outDir: `dist/${demo}`,
    assetsDir: "_demoer/assets",
    copyPublicDir: false,
    // unkernel's own JavaScript is about 1.7 MB and the page cannot boot without it, so splitting would not help.
    chunkSizeWarningLimit: 2500,
    rolldownOptions: { input: ["index.html", "_demoer/index.html"] },
  },
});
