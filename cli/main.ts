import { Command } from "@commander-js/extra-typings";
import { add } from "./commands/add";
import { check } from "./commands/check";
import { image } from "./commands/image";
import { list } from "./commands/list";
import { page } from "./commands/page";
import { shell } from "./commands/shell";
import { build, preview, serve } from "./commands/site";
import { CliError } from "./lib/errors";

const program = new Command("demoer")
  .description("Create, check, build and serve Demoer demos: a guide beside a Linux machine that runs in the browser. Each folder in demos/ is one demo.")
  .option("--verbose", "print where an unexpected error happened")
  .addCommand(add.helpGroup("Write a demo:"))
  .addCommand(page.helpGroup("Write a demo:"))
  .addCommand(check.helpGroup("Write a demo:"))
  .addCommand(list.helpGroup("Write a demo:"))
  .addCommand(image.helpGroup("Build and run:"))
  .addCommand(shell.helpGroup("Build and run:"))
  .addCommand(serve.helpGroup("Build and run:"))
  .addCommand(build.helpGroup("Build and run:"))
  .addCommand(preview.helpGroup("Build and run:"));

try {
  await program.parseAsync();
} catch (err) {
  if (err instanceof CliError) console.error(err.message);
  else if (program.opts().verbose) console.error(err);
  else console.error(`${err instanceof Error ? err.message : err}\n(--verbose shows where it happened)`);
  process.exit(1);
}
