import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const demo = process.env.DEMO;
if (!demo) throw new Error("Run Vite through pnpm run dev, build or preview <demo>.");

const CHUNK = 1 << 20;

// Writes only the non-zero chunks, so the disk image keeps its holes and dist/ stays the size of its data rather than 4 GiB.
function copySparse(from: string, to: string) {
  const src = fs.openSync(from, "r");
  const dst = fs.openSync(to, "w");
  const buf = Buffer.alloc(CHUNK);
  const size = fs.fstatSync(src).size;
  for (let pos = 0; pos < size; pos += CHUNK) {
    const n = fs.readSync(src, buf, 0, CHUNK, pos);
    if (buf.subarray(0, n).some((b) => b !== 0)) fs.writeSync(dst, buf, 0, n, pos);
  }
  fs.ftruncateSync(dst, size);
  fs.closeSync(src);
  fs.closeSync(dst);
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
  plugins: [react(), tailwindcss(), copyPublic()],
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
