import { Command } from "@commander-js/extra-typings";
import { listDemos, resolveDemo } from "../lib/demos";
import { CliError } from "../lib/errors";

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const check = new Command("check")
  .description("Check demo.json, the pages' numbering, links and images, and whether the disk image is built and current")
  .argument("[demo]", "the demo to check; every demo when left out")
  .action(async (name) => {
    const demos = name === undefined ? listDemos() : [resolveDemo(name)];
    if (!demos.length) throw new CliError("demos/ has no demo yet: create one with demoer add <name>.");
    const { checkDemo, formatProblem } = await import("../lib/check");
    let errors = 0;
    let warnings = 0;
    for (const demo of demos) {
      for (const problem of checkDemo(demo)) {
        console.log(formatProblem(problem));
        if (problem.severity === "error") errors++;
        else warnings++;
      }
    }
    const summary = `Checked ${demos.length === 1 ? demos[0] : count(demos.length, "demo")}: ${count(errors, "error")}, ${count(warnings, "warning")}.`;
    if (errors) throw new CliError(summary);
    console.log(summary);
  });
