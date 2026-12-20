import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { bundledBoot, createImageFromKwsparse, createKernel, directBackend, nodeFs, openDisk } from "unkernel/node";
import { attach } from "./attach";
import { demoPaths, readConfig, shown } from "./demos";
import { debianImage } from "./distro";
import { CliError } from "./errors";
import { kernelPath } from "./kernel";

export const loadKernel = () => WebAssembly.compile(readFileSync(kernelPath));

/** Boots Debian with an empty data disk, runs the demo's image/setup.sh in it as root, and keeps the data disk as the demo's disk.img, replacing the old one only if setup.sh succeeds. */
export async function buildImage(demo: string, { debug = false } = {}) {
  const paths = demoPaths(demo);
  const config = readConfig(demo);
  if (!existsSync(paths.setup)) throw new CliError(`${shown(paths.setup)} is missing.`);
  const started = performance.now();
  const elapsed = () => `${((performance.now() - started) / 1000).toFixed(1)}s`;
  const log = (message: string) => console.log(`[${elapsed()}] ${message}`);

  mkdirSync(path.dirname(paths.disk), { recursive: true });
  const distro = await debianImage();
  const kernel = await loadKernel();
  const building = `${paths.disk}.building`;
  rmSync(building, { force: true });
  const template = bundledBoot(kernel).datadisk;
  if (!template) throw new CliError("This unkernel release's kernel has no data disk template to build the image from.");
  await createImageFromKwsparse(building, template);

  const vm = await createKernel({
    kernel,
    distro,
    disks: [await openDisk(building)],
    net: directBackend(),
    memoryMiB: Math.max(config.memoryMiB, 1024),
  });
  try {
    await vm.mount("/mnt/src", nodeFs(paths.image), { readOnly: true });
    log(`booted, running ${shown(paths.setup)}`);

    // Pipes rather than a terminal: programs that see a terminal ask it for its colors and cursor position, and those replies would land in the build log as text.
    const setup = await vm.spawn("sudo", ["sh", "-c", "exec sh /mnt/src/setup.sh 2>&1"], { pty: false });
    await setup.stdin.close();
    await Promise.all([setup.stdout.pipeTo(new WritableStream({ write: stamped(elapsed) })).catch(() => {}), setup.stderr.cancel().catch(() => {})]);
    const ended = await setup.ended;
    if (ended.type !== "exit" || ended.code !== 0) {
      const failed = `${shown(paths.setup)} failed after ${elapsed()}: ${ended.type === "exit" ? `exit code ${ended.code}` : JSON.stringify(ended)}`;
      if (!debug) throw new CliError(`${failed}. The previous image, if any, is unchanged; rerun with --debug for a shell in the build machine.`);
      console.error(`\n${failed}.\nA root shell in the build machine, in /mnt/src. Exit it to discard this build.\n`);
      await attach(await vm.spawn("bash", ["-l"], { user: "root", cwd: "/mnt/src", cols: process.stdout.columns, rows: process.stdout.rows }));
      throw new CliError("Build discarded; the previous image, if any, is unchanged.");
    }
    log("setup.sh done, saving the disk");
    await vm.sync();
    await vm.exec("sudo", ["poweroff"]).catch(() => {});
    await vm.exited;
  } catch (err) {
    vm.stop();
    rmSync(building, { force: true });
    throw err;
  }

  renameSync(building, paths.disk);
  const { size, blocks } = statSync(paths.disk);
  log(`wrote ${shown(paths.disk)}: ${(size / 2 ** 30).toFixed(0)} GiB sparse, ${((blocks * 512) / 2 ** 20).toFixed(0)} MiB used`);
}

/** Writes the guest's output, putting the elapsed time before each line that starts with "==> ", the marker setup.sh scripts use for their steps. */
function stamped(elapsed: () => string) {
  const decoder = new TextDecoder();
  let atLineStart = true;
  return (bytes: Uint8Array) => {
    let out = "";
    for (const piece of decoder.decode(bytes, { stream: true }).split(/(?<=\n)/)) {
      if (atLineStart && piece.startsWith("==> ")) out += `[${elapsed()}] `;
      out += piece;
      atLineStart = piece.endsWith("\n");
    }
    process.stdout.write(out);
  };
}
