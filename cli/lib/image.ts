import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { bundledBoot, createImageFromKwsparse, createKernel, directBackend, nodeFs, openDisk } from "unkernel/node";
import { attach } from "./attach";
import { demoPaths, readConfig, shown } from "./demos";
import { debianImage } from "./distro";
import { CliError } from "./errors";
import { kernelPath } from "./kernel";
import { saveSources, snapshotSources } from "./sources";
import { finish, outputSteps, type Step, step } from "./progress";

export const loadKernel = () => WebAssembly.compile(readFileSync(kernelPath));

const seconds = (since: number) => `${((performance.now() - since) / 1000).toFixed(1)}s`;

/** Boots Debian with an empty data disk, runs the demo's image/setup.sh in it as root, and keeps the data disk as the demo's disk.img, replacing the old one only if setup.sh succeeds. */
export async function buildImage(demo: string, { debug = false } = {}) {
  const paths = demoPaths(demo);
  const config = readConfig(demo);
  if (!existsSync(paths.setup)) throw new CliError(`${shown(paths.setup)} is missing.`);
  const started = performance.now();

  mkdirSync(path.dirname(paths.disk), { recursive: true });
  const sources = snapshotSources(demo);
  const distro = await debianImage();
  const building = `${paths.disk}.building`;
  let active: Step | undefined = step("Booting the build machine");
  let vm: Awaited<ReturnType<typeof createKernel>> | undefined;
  try {
    const kernel = await loadKernel();
    rmSync(building, { force: true });
    const template = bundledBoot(kernel).datadisk;
    if (!template) throw new CliError("This unkernel release's kernel has no data disk template to build the image from.");
    await createImageFromKwsparse(building, template);
    vm = await createKernel({ kernel, distro, disks: [await openDisk(building)], net: directBackend(), memoryMiB: Math.max(config.memoryMiB, 1024) });
    await vm.mount("/mnt/src", nodeFs(paths.image), { readOnly: true });
    active.done("Booted the build machine");
    active = undefined;

    // Pipes rather than a terminal: programs that see a terminal ask it for its colors and cursor position, and those replies would land in the build log as text.
    const setup = await vm.spawn("sudo", ["sh", "-c", "exec sh /mnt/src/setup.sh 2>&1"], { pty: false });
    await setup.stdin.close();
    const output = outputSteps("Running setup.sh");
    await Promise.all([setup.stdout.pipeTo(new WritableStream({ write: output.write })).catch(() => {}), setup.stderr.cancel().catch(() => {})]);
    const ended = await setup.ended;
    if (ended.type !== "exit" || ended.code !== 0) {
      output.fail();
      const failed = `${shown(paths.setup)} failed after ${seconds(started)}: ${ended.type === "exit" ? `exit code ${ended.code}` : JSON.stringify(ended)}`;
      if (!debug) throw new CliError(`${failed}. The previous image, if any, is unchanged; rerun with --debug for a shell in the build machine.`);
      console.error(`\n${failed}.\nA root shell in the build machine, in /mnt/src. Exit it to discard this build.\n`);
      await attach(await vm.spawn("bash", ["-l"], { user: "root", cwd: "/mnt/src", cols: process.stdout.columns, rows: process.stdout.rows }));
      throw new CliError("Build discarded; the previous image, if any, is unchanged.");
    }
    output.done("setup.sh done");

    active = step("Saving the disk");
    await vm.sync();
    await vm.exec("sudo", ["poweroff"]).catch(() => {});
    await vm.exited;
    renameSync(building, paths.disk);
    saveSources(demo, sources);
  } catch (err) {
    active?.fail("Stopped");
    vm?.stop();
    rmSync(building, { force: true });
    throw err;
  }

  const { size, blocks } = statSync(paths.disk);
  active.done("Saved the disk");
  finish(`Built ${shown(paths.disk)} in ${seconds(started)}: ${(size / 2 ** 30).toFixed(0)} GiB sparse, ${((blocks * 512) / 2 ** 20).toFixed(0)} MiB used`);
}
