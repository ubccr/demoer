import { Command } from "@commander-js/extra-typings";
import { check } from "./commands/check";
import { image } from "./commands/image";
import { list } from "./commands/list";
import { newDemo } from "./commands/new";
import { page } from "./commands/page";
import { shell } from "./commands/shell";
import { build, dev, preview } from "./commands/vite";
import { CliError } from "./lib/errors";

const program = new Command("demoer")
  .description("Create, check, build and run Demoer demos. Each folder in demos/ is one demo.")
  .option("--verbose", "print where an unexpected error happened")
  .addCommand(newDemo.helpGroup("Write a demo:"))
  .addCommand(page.helpGroup("Write a demo:"))
  .addCommand(check.helpGroup("Write a demo:"))
  .addCommand(list.helpGroup("Write a demo:"))
  .addCommand(image.helpGroup("Build and run:"))
  .addCommand(shell.helpGroup("Build and run:"))
  .addCommand(dev.helpGroup("Build and run:"))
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
