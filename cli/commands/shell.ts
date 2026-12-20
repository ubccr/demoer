import { Command, InvalidArgumentError } from "@commander-js/extra-typings";
import { existsSync } from "node:fs";
import { demoPaths, readConfig, resolveDemo } from "../lib/demos";
import { CliError } from "../lib/errors";
import { kernelPath } from "../lib/kernel";

function forward(value: string, previous: string[]) {
  const ports = value.split(":").map(Number);
  if (ports.length !== 2 || !ports.every((p) => Number.isInteger(p) && p >= 1 && p <= 65535)) {
    throw new InvalidArgumentError("Give it as host:guest, such as 8080:80.");
  }
  return [...previous, value];
}

export const shell = new Command("shell")
  .description("Boot a demo's disk image in this terminal; changes are discarded on exit (Ctrl-] quits)")
  .argument("[demo]", "the demo, optional when demos/ holds only one")
  .option("--mount", "mount the demo's image/ folder read-only at /mnt/src, as during the image build")
  .option("--forward <host:guest>", "forward a port on this computer to one in the machine (repeatable)", forward, [])
  .action(async (name, opts) => {
    const demo = resolveDemo(name);
    const paths = demoPaths(demo);
    if (!existsSync(paths.disk)) throw new CliError(`No disk image for ${demo}: run demoer image ${demo} first.`);
    const { debianImage } = await import("../lib/distro");
    const args = ["--kernel", kernelPath, "--distro", await debianImage(), "--data", paths.disk, "--snapshot", "--mem", String(readConfig(demo).memoryMiB)];
    if (opts.mount) args.push("--mount", `${paths.image}:/mnt/src:ro`);
    for (const ports of opts.forward) {
      const [host, guest] = ports.split(":");
      args.push("--forward", ports);
      console.error(`Forwarding http://localhost:${host}/ to port ${guest} in the machine.`);
    }
    // unkernel's CLI runs as soon as it is imported, reading its arguments from process.argv; importing it here keeps it inside the compiled binary.
    process.argv = [process.argv[0], "unkernel", ...args];
    await import("../../node_modules/unkernel/dist/cli.mjs");
  });
