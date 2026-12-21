import { Command } from "@commander-js/extra-typings";
import fs from "node:fs";
import path from "node:path";
import { styleText } from "node:util";
import { demoPaths, listDemos, parseConfig, projectRoot } from "../lib/demos";
import { readPageFiles } from "../lib/pages";
import { imageState } from "../lib/sources";

type Image =
  | { state: "built"; builtAt: string; usedMiB: number }
  | { state: "stale"; file: string; change: "changed" | "added" | "removed" }
  | { state: "missing" };

interface DemoSummary {
  name: string;
  /** Missing when demo.json has errors. */
  title?: string;
  description?: string;
  pages: number;
  terminals?: number;
  app?: { title: string; port: number };
  image: Image;
}

function summarize(name: string): DemoSummary {
  const paths = demoPaths(name);
  const result = parseConfig(fs.readFileSync(paths.config, "utf8"));
  const config = result.ok ? result.config : undefined;
  const state = imageState(name);
  let image: Image = { state: "missing" };
  if (state.state === "stale") image = { state: "stale", file: path.relative(paths.dir, state.file), change: state.change };
  else if (state.state === "built") {
    const disk = fs.statSync(paths.disk);
    image = { state: "built", builtAt: disk.mtime.toISOString(), usedMiB: Math.round((disk.blocks * 512) / 2 ** 20) };
  }
  return {
    name,
    title: config?.title,
    description: config?.description,
    pages: fs.existsSync(paths.pages) ? readPageFiles(paths.pages).numbered.size : 0,
    terminals: config?.terminals.length,
    app: config?.app && { title: config.app.title, port: config.app.port },
    image,
  };
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "narrow" });

function ago(iso: string) {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return relative.format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return relative.format(-hours, "hour");
  const days = Math.round(hours / 24);
  return days < 60 ? relative.format(-days, "day") : iso.slice(0, 10);
}

/** The IMAGE column: its state in color, then what to know or do about it, dimmed. */
function imageCell(name: string, image: Image) {
  if (image.state === "built") return `${styleText("green", "built")} ${styleText("dim", `${ago(image.builtAt)}, ${image.usedMiB} MiB`)}`;
  if (image.state === "stale") return `${styleText("yellow", "out of date")}${styleText("dim", `: ${image.file} ${image.change}, run demoer image ${name}`)}`;
  return `${styleText("red", "not built")}${styleText("dim", `: run demoer image ${name}`)}`;
}

export const list = new Command("list")
  .alias("ls")
  .description("List the demos with their title, pages, app and disk image")
  .option("--json", "print the list as JSON, for scripts")
  .action((opts) => {
    const demos = listDemos().map(summarize);
    if (opts.json) return console.log(JSON.stringify(demos, null, 2));
    const dir = path.join(path.relative(process.cwd(), projectRoot()) || ".", "demos");
    if (!demos.length) return console.log(`No demos in ${dir}/ yet: create one with demoer add <name>.`);

    console.log(styleText("bold", `${demos.length} ${demos.length === 1 ? "demo" : "demos"} in ${dir}/`) + "\n");
    const header = ["NAME", "TITLE", "PAGES", "APP"];
    const rows = demos.map((demo) => [demo.name, demo.title ?? "demo.json has errors", String(demo.pages), demo.app ? `${demo.app.title} :${demo.app.port}` : "-"]);
    const widths = header.map((title, i) => Math.max(title.length, ...rows.map((row) => row[i].length)));
    const pad = (cell: string, i: number) => (i === 2 ? cell.padStart(widths[i]) : cell.padEnd(widths[i]));
    console.log(styleText("dim", [...header.map(pad), "IMAGE"].join("  ")));
    demos.forEach((demo, i) => {
      const styles: (Parameters<typeof styleText>[0] | undefined)[] = ["bold", demo.title === undefined ? "red" : undefined, undefined, demo.app ? undefined : "dim"];
      const cells = rows[i].map((cell, c) => (styles[c] ? styleText(styles[c], pad(cell, c)) : pad(cell, c)));
      console.log([...cells, imageCell(demo.name, demo.image)].join("  "));
    });
  });
