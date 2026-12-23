import { Command } from "@commander-js/extra-typings";
import { errorMessage } from "../../src/lib/error-message";
import { requireDemos, resolveDemo } from "../lib/demos";
import { CliError } from "../lib/errors";
import { imageState } from "../lib/sources";
import { count } from "../lib/text";

// Imported as an image is built because unkernel's SDK takes about 20 ms to load, which every other command would pay.
const buildImage = async (demo: string, opts?: { debug?: boolean }) => (await import("../lib/image")).buildImage(demo, opts);

export const image = new Command("image")
  .description("Build a demo's disk image by running its image/setup.sh in a Debian machine; with --all, build every image that is missing or out of date")
  .argument("[demo]", "the demo, optional when demos/ holds only one")
  .option("--all", "build the image of every demo that has none, or whose image/ files changed since it was built")
  .option("--debug", "when setup.sh fails, open a root shell in the build machine")
  .action(async (name, { all, debug }) => {
    if (!all) return buildImage(resolveDemo(name), { debug });
    if (name !== undefined) throw new CliError("Give a demo or --all, not both.");
    if (debug) throw new CliError("--debug opens a shell in one demo's build machine: name the demo instead of --all.");

    const demos = requireDemos();
    const failed: string[] = [];
    let built = 0;
    for (const demo of demos) {
      try {
        if (imageState(demo).state === "built") {
          console.log(`${demo}: up to date`);
          continue;
        }
        console.log(`${demo}: building`);
        await buildImage(demo);
        built++;
      } catch (err) {
        console.error(errorMessage(err));
        failed.push(demo);
      }
    }
    const summary = `${count(built, "image")} built, ${demos.length - built - failed.length} up to date`;
    if (failed.length) throw new CliError(`${summary}, ${failed.length} failed: ${failed.join(", ")}.`);
    console.log(`${summary}.`);
  });
