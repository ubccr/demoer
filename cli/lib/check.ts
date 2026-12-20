import fs from "node:fs";
import path from "node:path";
import { demoPaths, parseConfig, shown } from "./demos";
import { CliError } from "./errors";
import { findLinks, findTitle } from "./markdown";
import { contiguousCount, readPageFiles } from "./pages";
import { imageState } from "./sources";

export interface Problem {
  severity: "error" | "warning";
  /** Relative to the project folder. */
  file: string;
  line?: number;
  message: string;
}

export function checkDemo(demo: string): Problem[] {
  const paths = demoPaths(demo);
  const problems: Problem[] = [];
  const add = (severity: Problem["severity"], file: string, message: string, line?: number) =>
    problems.push({ severity, file: shown(file), message, line });

  const configText = fs.readFileSync(paths.config, "utf8");
  const config = parseConfig(configText);
  if (!config.ok) for (const { message, key } of config.problems) add("error", paths.config, message, key ? lineOf(configText, `"${key}"`) : undefined);

  if (!fs.existsSync(paths.pages)) {
    add("error", paths.pages, "missing: the guide needs at least pages/1.md");
  } else {
    const files = readPageFiles(paths.pages);
    for (const name of files.misnamed) add("error", path.join(paths.pages, name), "pages are named by their number, 1.md, 2.md and so on, so this one is out of order in the guide");
    for (const name of files.subfolders) add("warning", path.join(paths.pages, name), "the build only includes files directly in pages/, so nothing in this folder can be shown");
    const count = contiguousCount(files);
    if (!files.numbered.size) add("error", paths.pages, "no pages: the guide needs at least pages/1.md");
    else if (count === undefined) {
      const missing = Array.from({ length: Math.max(...files.numbered.keys()) }, (_, i) => i + 1).filter((n) => !files.numbered.has(n));
      add("error", paths.pages, `pages must be numbered from 1 without gaps; missing ${missing.map((n) => `${n}.md`).join(", ")}`);
    }

    for (const [page, name] of [...files.numbered].sort(([a], [b]) => a - b)) {
      const file = path.join(paths.pages, name);
      const text = fs.readFileSync(file, "utf8");
      if (!findTitle(text)) add("warning", file, `no "# " heading, so the contents menu calls it "Page ${page}"`);

      for (const link of findLinks(text)) {
        const { target, line } = link;
        if (/^[a-z][a-z\d+.-]*:/i.test(target) || target.startsWith("/")) continue;
        if (target.startsWith("#")) {
          const n = Number(target.slice(1));
          if (!Number.isInteger(n) || n < 1) add("error", file, `${target} opens page 1: links within the guide are to page numbers, #1 to #${count ?? files.numbered.size}`, line);
          else if (count !== undefined && n > count) add("error", file, `${target} links to a page that does not exist; the guide has ${count}`, line);
          continue;
        }
        const relative = target.replace(/^\.\//, "").split(/[?#]/)[0];
        if (!link.image) add("error", file, `${target}: only images are given a built URL, so a link to a file beside the pages is broken`, line);
        else if (relative.includes("/")) add("error", file, `${target}: the build only includes images directly in pages/`, line);
        else if (!fs.existsSync(path.join(paths.pages, relative))) add("error", file, `${target}: no such file in pages/`, line);
      }
    }
  }

  if (!fs.existsSync(paths.setup)) add("error", paths.setup, "missing: demoer image runs it to build the machine's disk");
  const image = imageState(demo);
  if (image.state === "missing") add("error", paths.disk, `not built: run demoer image ${demo}`);
  else if (image.state === "stale") add("warning", paths.disk, `${shown(image.file)} ${CHANGES[image.change]} since it was built: run demoer image ${demo} to rebuild it`);

  return problems;
}

const CHANGES = { changed: "changed", added: "was added", removed: "was removed" };

export function formatProblem({ severity, file, line, message }: Problem) {
  return `${file}${line ? `:${line}` : ""}: ${severity}: ${message}`;
}

/** Prints the demo's problems, and throws if any is an error. */
export function requireNoErrors(demo: string) {
  const problems = checkDemo(demo);
  for (const problem of problems) console.log(formatProblem(problem));
  const errors = problems.filter((p) => p.severity === "error").length;
  if (errors) throw new CliError(`${demo} has ${errors} ${errors === 1 ? "error" : "errors"}: fix them, or build anyway with --no-check.`);
}

function lineOf(text: string, needle: string) {
  const at = text.indexOf(needle);
  return at < 0 ? undefined : text.slice(0, at).split("\n").length;
}
