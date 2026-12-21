import { createKernel, directBackend, type KernelInstance, nodeFs, openDisk } from "unkernel/node";
import { attach } from "./attach";
import { demoPaths, readConfig } from "./demos";
import { debianImage } from "./distro";
import { loadKernel } from "./kernel";
import { step } from "./progress";

/** Boots a demo's disk with its writes kept in memory, and attaches this terminal to a login shell in it as the demo's user. */
export async function runShell(demo: string, { mount }: { mount: boolean }) {
  const paths = demoPaths(demo);
  const booting = step(`Booting ${demo}`);
  let vm: KernelInstance;
  try {
    vm = await createKernel({
      kernel: await loadKernel(),
      distro: await debianImage(),
      disks: [await openDisk(paths.disk, { snapshot: true })],
      net: directBackend(),
      memoryMiB: readConfig(demo).memoryMiB,
    });
    if (mount) await vm.mount("/mnt/src", nodeFs(paths.image), { readOnly: true });
  } catch (err) {
    booting.fail(`Could not boot ${demo}`);
    throw err;
  }
  booting.done(`Booted ${demo}`);
  if (mount) console.log(`${paths.image}/ is at /mnt/src, read-only.`);
  console.log("Changes are discarded when the shell exits; Ctrl-] quits at once.\n");

  const shell = await vm.spawn(undefined, [], { cols: process.stdout.columns, rows: process.stdout.rows });
  await attach(shell, {
    onEscape() {
      process.stdout.write("Quit; changes discarded.\r\n");
      void vm.stop();
    },
  });
  await vm.stop();
}
