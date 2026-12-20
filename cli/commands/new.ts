import { Command } from "@commander-js/extra-typings";
import path from "node:path";
import { createDemo } from "../lib/new";

export const newDemo = new Command("new")
  .description("Create a demo by copying another one, without its disk image")
  .argument("<name>", "the new demo's folder in demos/: lowercase letters, digits and hyphens")
  .option("--from <demo>", "the demo to copy", "nginx")
  .option("--title <text>", "shown in the header and the browser tab (default: the name, capitalized)")
  .action((name, opts) => {
    const dir = path.relative(process.cwd(), createDemo(name, opts)) || ".";
    console.log(`Created ${dir} from demos/${opts.from}. Next:
  1. Edit ${path.join(dir, "demo.json")}, the pages in ${path.join(dir, "pages")}/, and ${path.join(dir, "image/setup.sh")}.
  2. demoer image ${name}    builds the machine's disk
  3. demoer dev ${name}      serves it at http://localhost:5173/`);
  });
