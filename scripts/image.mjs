// Boots unkernel's Debian image under Node with an empty data disk, runs the demo's image/setup.sh in it as root, and keeps the data disk as the demo's disk image. Run it through scripts/demoer.mjs, which sets DEMO.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bundledBoot, createImageFromKwsparse, createKernel, directBackend, fetchDistro, nodeFs, openDisk } from "unkernel/node";

const root = fileURLToPath(new URL("..", import.meta.url));
const demo = process.env.DEMO;
if (!demo) throw new Error("Run this as pnpm run image <demo>.");
const source = `${root}demos/${demo}`;
const config = JSON.parse(readFileSync(`${source}/demo.json`, "utf8"));
const out = `${root}public/_demoer/images`;
const distroPath = `${out}/debian.erofs`;
const diskPath = `${out}/${demo}/disk.img`;
const started = performance.now();
const elapsed = () => `${((performance.now() - started) / 1000).toFixed(1)}s`;

mkdirSync(`${out}/${demo}`, { recursive: true });
const distro = await fetchDistro("debian");
// Rewriting the file changes its ETag, and a browser that is reading it at the time then refuses to continue.
if (!existsSync(distroPath) || statSync(distroPath).size !== statSync(distro).size) copyFileSync(distro, distroPath);

// This unkernel release's loader cannot read a file path, so the kernel is compiled here.
const kernel = await WebAssembly.compile(readFileSync(fileURLToPath(import.meta.resolve("unkernel/unkernel.wasm"))));
rmSync(diskPath, { force: true });
await createImageFromKwsparse(diskPath, bundledBoot(kernel).datadisk);

const vm = await createKernel({
  kernel,
  distro: distroPath,
  disks: [await openDisk(diskPath)],
  net: directBackend(),
  memoryMiB: Math.max(config.memoryMiB ?? 0, 1024),
});
await vm.mount("/mnt/src", nodeFs(`${source}/image`), { readOnly: true });
console.log(`[${elapsed()}] booted, running demos/${demo}/image/setup.sh`);

const setup = await vm.spawn("sudo", ["sh", "/mnt/src/setup.sh"], { cols: 120, rows: 40 });
setup.output.pipeTo(new WritableStream({ write: (b) => process.stdout.write(b) })).catch(() => {});
const ended = await setup.ended;
if (ended.type !== "exit" || ended.code !== 0) {
  console.error(`demos/${demo}/image/setup.sh failed: ${JSON.stringify(ended)}`);
  process.exit(1);
}

await vm.sync();
await vm.exec("sudo", ["poweroff"]).catch(() => {});
await vm.exited;

const { size, blocks } = statSync(diskPath);
console.log(`[${elapsed()}] wrote ${diskPath}: ${(size / 2 ** 30).toFixed(0)} GiB sparse, ${((blocks * 512) / 2 ** 20).toFixed(0)} MiB used`);
process.exit(0);
