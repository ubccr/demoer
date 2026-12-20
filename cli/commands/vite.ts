import { Command } from "@commander-js/extra-typings";
import { requireNoErrors } from "../lib/check";
import { resolveDemo } from "../lib/demos";
import { runTool } from "../lib/tools";

const DEMO = "the demo, optional when demos/ holds only one";
const VITE_ARGS = "options for Vite, such as --host 0.0.0.0 --port 5174";

/** With the demo left out, Vite's first option lands in the demo's place. */
function split(name: string | undefined, viteArgs: string[]): [string, string[]] {
  return name?.startsWith("-") ? [resolveDemo(undefined), [name, ...viteArgs]] : [resolveDemo(name), viteArgs];
}

const vite = (demo: string, args: string[]) => runTool(demo, [process.execPath, "--bun", "vite", ...args]);

export const dev = new Command("dev")
  .description("Serve a demo at http://localhost:5173/ with live reload")
  .argument("[demo]", DEMO)
  .argument("[vite-args...]", VITE_ARGS)
  .allowUnknownOption()
  .action((name, viteArgs) => {
    const [demo, args] = split(name, viteArgs);
    vite(demo, args);
  });

export const build = new Command("build")
  .description("Check a demo, then build its site into dist/<demo>/")
  .argument("[demo]", DEMO)
  .argument("[vite-args...]", VITE_ARGS)
  .option("--no-check", "build even when demoer check finds errors")
  .allowUnknownOption()
  .action((name, viteArgs, { check }) => {
    const [demo, args] = split(name, viteArgs);
    if (check) requireNoErrors(demo);
    vite(demo, ["build", ...args]);
  });

export const preview = new Command("preview")
  .description("Serve a demo's built site from dist/<demo>/ at http://localhost:4173/")
  .argument("[demo]", DEMO)
  .argument("[vite-args...]", VITE_ARGS)
  .allowUnknownOption()
  .action((name, viteArgs) => {
    const [demo, args] = split(name, viteArgs);
    vite(demo, ["preview", ...args]);
  });
