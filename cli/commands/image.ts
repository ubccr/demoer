import { Command } from "@commander-js/extra-typings";
import { resolveDemo } from "../lib/demos";

export const image = new Command("image")
  .description("Build a demo's disk image by running its image/setup.sh in a Debian machine")
  .argument("[demo]", "the demo, optional when demos/ holds only one")
  .option("--debug", "when setup.sh fails, open a root shell in the build machine")
  .action(async (name, { debug }) => {
    // Imported here because unkernel's SDK takes about 20 ms to load, which every other command would pay.
    const { buildImage } = await import("../lib/image");
    await buildImage(resolveDemo(name), { debug });
  });
