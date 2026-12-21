import { existsSync } from "node:fs";
import { Command } from "@commander-js/extra-typings";
import { demoPaths, resolveDemo } from "../lib/demos";
import { CliError } from "../lib/errors";

export const shell = new Command("shell")
  .description("Boot a demo's disk image in this terminal; changes are discarded on exit (Ctrl-] quits)")
  .argument("[demo]", "the demo, optional when demos/ holds only one")
  .option("--mount", "mount the demo's image/ folder read-only at /mnt/src, as during the image build")
  .action(async (name, opts) => {
    const demo = resolveDemo(name);
    if (!existsSync(demoPaths(demo).disk)) throw new CliError(`No disk image for ${demo}: run demoer image ${demo} first.`);
    const { runShell } = await import("../lib/shell");
    await runShell(demo, { mount: !!opts.mount });
  });
