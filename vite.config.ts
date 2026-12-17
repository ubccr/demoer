import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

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
        const to = path.join(outDir, path.relative(publicDir, from));
        fs.mkdirSync(path.dirname(to), { recursive: true });
        copySparse(from, to);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), copyPublic()],
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
  // Pre-bundling rewrites unkernel's new URL(..., import.meta.url) asset and worker paths, so the kernel cannot find them.
  optimizeDeps: { exclude: ["unkernel"] },
  server: { port: 5173, strictPort: true },
  build: {
    assetsDir: "_demoer/assets",
    copyPublicDir: false,
    // unkernel's own JavaScript is about 1.7 MB and the page cannot boot without it, so splitting would not help.
    chunkSizeWarningLimit: 2500,
    rolldownOptions: { input: ["index.html", "_demoer/index.html"] },
  },
});
