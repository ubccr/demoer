import { Command } from "@commander-js/extra-typings";
import path from "node:path";
import { addDemo } from "../lib/add";
import { TEMPLATES } from "../lib/embedded";

export const add = new Command("add")
  .alias("new")
  .description("Create a demo from a template or another demo; starts a project here when there is none")
  .argument("<name>", "the new demo's folder in demos/: lowercase letters, digits and hyphens")
  .option("--from <template|demo>", `a template (${TEMPLATES.join(" or ")}) or one of the project's demos`, "nginx")
  .option("--title <text>", "shown in the header and the browser tab (default: the name, capitalized)")
  .action(async (name, opts) => {
    const dir = path.relative(process.cwd(), await addDemo(name, opts)) || ".";
    console.log(`Created ${dir} from ${opts.from}. Next:
  1. Edit ${path.join(dir, "demo.json")}, the pages in ${path.join(dir, "pages")}/, and ${path.join(dir, "image/setup.sh")}.
  2. demoer image ${name}    builds the machine's disk
  3. demoer serve ${name}    serves it at http://localhost:5173/, updating as you edit`);
  });
