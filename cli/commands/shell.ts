import { Command, InvalidArgumentError } from "@commander-js/extra-typings";
import { existsSync } from "node:fs";
import { demoPaths, resolveDemo } from "../lib/demos";
import { CliError } from "../lib/errors";
import type { Forward } from "../lib/shell";

function forward(value: string, previous: Forward[]) {
  const ports = value.split(":").map(Number);
  if (ports.length !== 2 || !ports.every((p) => Number.isInteger(p) && p >= 1 && p <= 65535)) {
    throw new InvalidArgumentError("Give it as host:guest, such as 8080:80.");
  }
  return [...previous, { host: ports[0], guest: ports[1] }];
}

export const shell = new Command("shell")
  .description("Boot a demo's disk image in this terminal; changes are discarded on exit (Ctrl-] quits)")
  .argument("[demo]", "the demo, optional when demos/ holds only one")
  .option("--mount", "mount the demo's image/ folder read-only at /mnt/src, as during the image build")
  .option("--forward <host:guest>", "forward a port on this computer to one in the machine (repeatable)", forward, [] as Forward[])
  .action(async (name, opts) => {
    const demo = resolveDemo(name);
    if (!existsSync(demoPaths(demo).disk)) throw new CliError(`No disk image for ${demo}: run demoer image ${demo} first.`);
    const { runShell } = await import("../lib/shell");
    await runShell(demo, { mount: !!opts.mount, forwards: opts.forward });
  });
