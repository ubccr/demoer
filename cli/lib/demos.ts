import fs from "node:fs";
import path from "node:path";
import { AppSchema, type DemoConfig, DemoSchema, TerminalSchema } from "../../src/lib/demo-schema";
import { CliError } from "./errors";

// DEMOER_ROOT points the CLI at another checkout, as the tests do with temporary demos.
export const root = path.resolve(process.env.DEMOER_ROOT ?? path.join(import.meta.dirname, "../.."));
export const demosDir = path.join(root, "demos");
export const imagesDir = path.join(root, "public/_demoer/images");
export const distroImage = path.join(imagesDir, "debian.erofs");

export function demoPaths(demo: string) {
  const dir = path.join(demosDir, demo);
  return {
    dir,
    config: path.join(dir, "demo.json"),
    pages: path.join(dir, "pages"),
    image: path.join(dir, "image"),
    setup: path.join(dir, "image/setup.sh"),
    disk: path.join(imagesDir, demo, "disk.img"),
  };
}

export function listDemos() {
  if (!fs.existsSync(demosDir)) return [];
  return fs
    .readdirSync(demosDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(demoPaths(entry.name).config))
    .map((entry) => entry.name)
    .sort();
}

/** The demo a command acts on: the one named, or the only one when demos/ holds a single demo. */
export function resolveDemo(name: string | undefined) {
  const demos = listDemos();
  if (name === undefined) {
    if (demos.length === 1) return demos[0];
    throw new CliError(demos.length ? `Name the demo, one of: ${demos.join(", ")}.` : "demos/ has no demo yet: create one with demoer new <name>.");
  }
  if (!demos.includes(name)) throw new CliError(`There is no demos/${name}/demo.json. The demos are: ${demos.join(", ") || "none"}.`);
  return name;
}

export type ConfigResult = { ok: true; config: DemoConfig } | { ok: false; problems: { message: string; key?: string }[] };

export function parseConfig(text: string): ConfigResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    return { ok: false, problems: [{ message: `not valid JSON: ${(err as Error).message}` }] };
  }
  const result = DemoSchema.safeParse(json);
  if (result.success) return { ok: true, config: result.data };
  return {
    ok: false,
    problems: result.error.issues.map((issue) => {
      const unknown = issue.code === "unrecognized_keys" ? issue.keys[0] : undefined;
      const at = unknown === undefined ? issue.path : [...issue.path, unknown];
      const known = unknown && KNOWN_KEYS.find((k) => k.toLowerCase() === unknown.toLowerCase());
      const message = `${at.length ? `${at.join(".")}: ` : ""}${issue.message}${known ? ` (did you mean "${known}"?)` : ""}`;
      return { message, key: at.findLast((p): p is string => typeof p === "string") };
    }),
  };
}

const KNOWN_KEYS = [...new Set([DemoSchema, TerminalSchema, AppSchema].flatMap((schema) => Object.keys(schema.shape)))];

export function readConfig(demo: string): DemoConfig {
  const file = demoPaths(demo).config;
  const result = parseConfig(fs.readFileSync(file, "utf8"));
  if (result.ok) return result.config;
  throw new CliError(`${path.relative(root, file)} is not valid:\n${result.problems.map((p) => `  ${p.message}`).join("\n")}\nRun demoer check ${demo} for details.`);
}
