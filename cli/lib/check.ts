import fs from "node:fs";
import path from "node:path";
import { findNodeAtLocation, type Node, parseTree } from "jsonc-parser";
import { isExternal } from "../../src/lib/pages";
import { demoPaths, indexMarkdown, parseConfig, shown } from "./demos";
import { CliError } from "./errors";
import { findLinks, findTitle, type Link } from "./markdown";
import { contiguousCount, readPageFiles } from "./pages";
import { imageState, staleMessage } from "./sources";
import { count } from "./text";

export interface Problem {
  severity: "error" | "warning";
  /** Relative to the project folder. */
  file: string;
  line?: number;
  message: string;
}

const problemOf =
  (severity: Problem["severity"]) =>
  (file: string, message: string, line?: number): Problem => ({ severity, file: shown(file), line, message });
const error = problemOf("error");
const warning = problemOf("warning");

export function checkDemo(demo: string): Problem[] {
  const paths = demoPaths(demo);
  return [...checkConfig(paths.config), ...checkPages(paths.pages), ...checkImage(demo)];
}

function checkConfig(file: string): Problem[] {
  const text = fs.readFileSync(file, "utf8");
  const config = parseConfig(text);
  if (config.ok) return [];
  const tree = parseTree(text);
  return config.problems.map((found) => error(file, found.message, tree && found.path && lineOf(text, tree, found.path)));
}

/** The line of the value at a path of keys in a JSON document, or of the nearest value above it when there is none, as for a missing key. */
function lineOf(text: string, tree: Node, keys: (string | number)[]) {
  let node = tree;
  for (const key of keys) {
    const child = findNodeAtLocation(node, [key]);
    if (!child) break;
    node = child;
  }
  return text.slice(0, node.offset).split("\n").length;
}

function checkPages(dir: string): Problem[] {
  if (!fs.existsSync(dir)) return [error(dir, "missing: the guide needs at least pages/1.md")];
  const files = readPageFiles(dir);
  const pages = contiguousCount(files);
  const problems = [
    ...files.misnamed.map((name) => error(path.join(dir, name), "pages are named by their number, 1.md, 2.md and so on, so this one is out of order in the guide")),
    ...files.subfolders.map((name) => warning(path.join(dir, name), "the build only includes files directly in pages/, so nothing in this folder can be shown")),
  ];
  if (!files.numbered.size) problems.push(error(dir, "no pages: the guide needs at least pages/1.md"));
  else if (pages === undefined) {
    const missing = Array.from({ length: Math.max(...files.numbered.keys()) }, (_, i) => i + 1).filter((n) => !files.numbered.has(n));
    problems.push(error(dir, `pages must be numbered from 1 without gaps; missing ${missing.map((n) => `${n}.md`).join(", ")}`));
  }

  for (const [page, name] of [...files.numbered].sort(([a], [b]) => a - b)) {
    const file = path.join(dir, name);
    const text = fs.readFileSync(file, "utf8");
    if (!findTitle(text)) problems.push(warning(file, `no "# " heading, so the contents menu calls it "Page ${page}"`));
    for (const link of findLinks(text)) {
      const wrong = linkProblem(dir, link, pages ?? files.numbered.size, pages !== undefined);
      if (wrong) problems.push(error(file, wrong, link.line));
    }
  }
  return problems;
}

/** What is wrong with a page's link or image, if anything; a link past the last page only counts when the pages are numbered without gaps. */
function linkProblem(dir: string, { target, image }: Link, pages: number, gapless: boolean) {
  if (target.startsWith("#")) {
    const n = Number(target.slice(1));
    if (!Number.isInteger(n) || n < 1) return `${target} opens page 1: links within the guide are to page numbers, #1 to #${pages}`;
    return gapless && n > pages ? `${target} links to a page that does not exist; the guide has ${pages}` : undefined;
  }
  if (isExternal(target)) return undefined;
  if (!image) return `${target}: only images are given a built URL, so a link to a file beside the pages is broken`;
  const relative = target.replace(/^\.\//, "").split(/[?#]/)[0];
  if (relative.includes("/")) return `${target}: the build only includes images directly in pages/`;
  return fs.existsSync(path.join(dir, relative)) ? undefined : `${target}: no such file in pages/`;
}

function checkImage(demo: string): Problem[] {
  const paths = demoPaths(demo);
  const problems = fs.existsSync(paths.setup) ? [] : [error(paths.setup, "missing: demoer image runs it to build the machine's disk")];
  const image = imageState(demo);
  if (image.state === "missing") problems.push(error(paths.disk, `not built: run demoer image ${demo}`));
  else if (image.state === "stale") problems.push(warning(paths.disk, staleMessage(demo, image)));
  return problems;
}

function checkIndexMarkdown(): Problem[] {
  const file = indexMarkdown();
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8");
  const problems = findTitle(text) ? [] : [warning(file, 'no "# " heading, so the browser tab calls the index page "Demos"')];
  for (const { target, line } of findLinks(text)) {
    if (!URL.canParse(target)) problems.push(error(file, `${target}: the build copies nothing beside the index page, so links and images need a full URL such as https://example.org/`, line));
  }
  return problems;
}

export function formatProblem({ severity, file, line, message }: Problem) {
  return `${file}${line ? `:${line}` : ""}: ${severity}: ${message}`;
}

export function report(demos: string[], { index = false } = {}) {
  const problems = [...demos.flatMap(checkDemo), ...(index ? checkIndexMarkdown() : [])];
  for (const problem of problems) console.log(formatProblem(problem));
  const errors = problems.filter((p) => p.severity === "error").length;
  return { errors, warnings: problems.length - errors };
}

export function requireNoErrors(...args: Parameters<typeof report>) {
  const { errors } = report(...args);
  if (errors) throw new CliError(`Not built, because of ${count(errors, "error")}: fix them, or build anyway with --no-check.`);
}
