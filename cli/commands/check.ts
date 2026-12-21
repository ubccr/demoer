import { Command } from "@commander-js/extra-typings";
import { listDemos, resolveDemo } from "../lib/demos";
import { CliError } from "../lib/errors";
import { count } from "../lib/text";

export const check = new Command("check")
  .description("Check demo.json, the pages' numbering, links and images, and whether the disk image is built and current")
  .argument("[demo]", "the demo to check; every demo, and demos/index.md, when left out")
  .action(async (name) => {
    const demos = name === undefined ? listDemos() : [resolveDemo(name)];
    if (!demos.length) throw new CliError("demos/ has no demo yet: create one with demoer add <name>.");
    const { report } = await import("../lib/check");
    const { errors, warnings } = report(demos, { index: name === undefined });
    const summary = `Checked ${demos.length === 1 ? demos[0] : count(demos.length, "demo")}: ${count(errors, "error")}, ${count(warnings, "warning")}.`;
    if (errors) throw new CliError(summary);
    console.log(summary);
  });
