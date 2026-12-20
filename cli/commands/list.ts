import { Command } from "@commander-js/extra-typings";
import fs from "node:fs";
import path from "node:path";
import { imageState } from "../lib/check";
import { demoPaths, listDemos, parseConfig, root } from "../lib/demos";
import { readPageFiles } from "../lib/pages";

export const list = new Command("list")
  .description("List the demos with their title, pages and disk image")
  .action(() => {
    const rows = listDemos().map((demo) => {
      const paths = demoPaths(demo);
      const config = parseConfig(fs.readFileSync(paths.config, "utf8"));
      const pages = fs.existsSync(paths.pages) ? readPageFiles(paths.pages).numbered.size : 0;
      const image = imageState(demo);
      return [
        demo,
        config.ok ? config.config.title : "(demo.json has errors)",
        `${pages} ${pages === 1 ? "page" : "pages"}`,
        image.state === "stale" ? `image older than ${path.relative(paths.image, image.newer)}` : image.state === "built" ? "image built" : "no image",
      ];
    });
    if (!rows.length) return console.log(`No demos in ${path.relative(process.cwd(), path.join(root, "demos")) || "demos"}/ yet: create one with demoer new <name>.`);
    const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
    for (const row of rows) console.log(row.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd());
  });
