import net from "node:net";
import { createKernel, directBackend, type KernelInstance, nodeFs, openDisk } from "unkernel/node";
import { attach } from "./attach";
import { demoPaths, readConfig } from "./demos";
import { debianImage } from "./distro";
import { CliError } from "./errors";
import { loadKernel } from "./kernel";
import { step } from "./progress";

export interface Forward {
  host: number;
  guest: number;
}

/** Boots a demo's disk with its writes kept in memory, and attaches this terminal to a login shell in it as the demo's user. */
export async function runShell(demo: string, { mount, forwards }: { mount: boolean; forwards: Forward[] }) {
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
    for (const ports of forwards) await forward(vm, ports);
  } catch (err) {
    booting.fail(`Could not boot ${demo}`);
    throw err;
  }
  booting.done(`Booted ${demo}`);
  for (const { host, guest } of forwards) console.log(`http://localhost:${host}/ goes to port ${guest} in the machine.`);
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

/** Listens on host on this computer's loopback, and connects each connection to guest on the machine's loopback. */
async function forward(vm: KernelInstance, { host, guest }: Forward) {
  const server = net.createServer({ allowHalfOpen: true, pauseOnConnect: true }, async (sock) => {
    sock.on("error", () => {});
    let conn: Awaited<ReturnType<KernelInstance["connect"]>>;
    try {
      conn = await vm.connect(guest);
    } catch {
      return sock.resetAndDestroy();
    }
    const toGuest = conn.writable.getWriter();
    sock.on("data", (chunk: Buffer) => {
      sock.pause();
      toGuest.write(new Uint8Array(chunk)).then(() => sock.resume(), () => sock.destroy());
    });
    sock.on("end", () => void toGuest.close().catch(() => {}));
    sock.on("close", (hadError) => void (hadError ? toGuest.abort() : conn.close()).catch(() => {}));
    sock.resume();
    try {
      for await (const chunk of conn.readable) if (!sock.write(chunk)) await new Promise((resolve) => sock.once("drain", resolve).once("close", resolve));
      sock.end();
    } catch {
      sock.resetAndDestroy();
    }
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(host, "127.0.0.1", resolve)).catch((err: Error) => {
    throw new CliError(`Could not listen on port ${host}: ${err.message}`);
  });
  server.unref();
}
