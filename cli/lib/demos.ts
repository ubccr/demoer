import fs from "node:fs";
import path from "node:path";
import { AppSchema, type DemoConfig, DemoSchema, TerminalSchema } from "../../src/lib/demo-schema";
import { errorMessage } from "../../src/lib/error-message";
import { CliError } from "./errors";

/** The nearest folder, from start up, that holds a demos/ folder; DEMOER_ROOT overrides the search, as the tests do. */
export function findProject(start = process.cwd()) {
  if (process.env.DEMOER_ROOT) return path.resolve(process.env.DEMOER_ROOT);
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    if (fs.statSync(path.join(dir, "demos"), { throwIfNoEntry: false })?.isDirectory()) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
}

export function projectRoot() {
  const root = findProject();
  if (!root) throw new CliError("No demos/ folder here or in a folder above: run demoer add <name> to start a project in this folder.");
  return root;
}

export const distDir = () => path.join(projectRoot(), "dist");

export function demoPaths(demo: string) {
  const root = projectRoot();
  const dir = path.join(root, "demos", demo);
  return {
    dir,
    config: path.join(dir, "demo.json"),
    pages: path.join(dir, "pages"),
    image: path.join(dir, "image"),
    setup: path.join(dir, "image/setup.sh"),
    disk: path.join(root, ".demoer/images", demo, "disk.img"),
    dist: path.join(distDir(), demo),
  };
}

export const indexMarkdown = () => path.join(projectRoot(), "demos/index.md");

/** A path for messages: relative to the project when inside it. */
export function shown(file: string) {
  const relative = path.relative(projectRoot(), file) || ".";
  return relative.split(path.sep)[0] === ".." ? file : relative;
}

export function listDemos() {
  const demos = path.join(projectRoot(), "demos");
  return fs
    .readdirSync(demos, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(demos, entry.name, "demo.json")))
    .map((entry) => entry.name)
    .sort();
}

export function requireDemos() {
  const demos = listDemos();
  if (!demos.length) throw new CliError("demos/ has no demo yet: create one with demoer add <name>.");
  return demos;
}

/** The demo a command acts on: the one named, or the only one when demos/ holds a single demo. */
export function resolveDemo(name: string | undefined) {
  const demos = requireDemos();
  if (name === undefined) {
    if (demos.length === 1) return demos[0];
    throw new CliError(`Name the demo, one of: ${demos.join(", ")}.`);
  }
  if (!demos.includes(name)) throw new CliError(`There is no demos/${name}/demo.json. The demos are: ${demos.join(", ")}.`);
  return name;
}

export type ConfigResult = { ok: true; config: DemoConfig } | { ok: false; problems: { message: string; path?: (string | number)[] }[] };

export function parseConfig(text: string): ConfigResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    return { ok: false, problems: [{ message: `not valid JSON: ${errorMessage(err)}` }] };
  }
  const result = DemoSchema.safeParse(json);
  if (result.success) return { ok: true, config: result.data };
  return {
    ok: false,
    problems: result.error.issues.map((issue) => {
      const unknown = issue.code === "unrecognized_keys" ? issue.keys[0] : undefined;
      const at = (unknown === undefined ? issue.path : [...issue.path, unknown]).filter((key) => typeof key !== "symbol");
      const known = unknown && KNOWN_KEYS.find((k) => k.toLowerCase() === unknown.toLowerCase());
      return { message: `${at.length ? `${at.join(".")}: ` : ""}${issue.message}${known ? ` (did you mean "${known}"?)` : ""}`, path: at };
    }),
  };
}

const KNOWN_KEYS = [...new Set([DemoSchema, TerminalSchema, AppSchema].flatMap((schema) => Object.keys(schema.shape)))];

export function readConfig(demo: string): DemoConfig {
  const file = demoPaths(demo).config;
  const result = parseConfig(fs.readFileSync(file, "utf8"));
  if (result.ok) return result.config;
  throw new CliError(`${shown(file)} is not valid:\n${result.problems.map((p) => `  ${p.message}`).join("\n")}\nRun demoer check ${demo} for details.`);
}
