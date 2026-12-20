import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { demoPaths, findProject, listDemos } from "./demos";
import { bundleFiles, TEMPLATES } from "./embedded";
import { CliError } from "./errors";

/** Copies a template or one of the project's demos to demos/<name> and sets its title, starting a project in the current folder when there is none; returns the new demo's folder. */
export function addDemo(name: string, { from, title }: { from: string; title?: string }) {
  if (!/^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(name)) {
    throw new CliError(`"${name}" can't name a demo: use lowercase letters, digits and hyphens, since it becomes the demo's subdomain.`);
  }
  const root = findProject() ?? process.cwd();
  if (!fs.existsSync(path.join(root, "demos"))) startProject(root);
  const target = demoPaths(name).dir;
  if (fs.existsSync(target)) throw new CliError(`demos/${name} already exists.`);

  const files = listDemos().includes(from) ? demoFiles(root, demoPaths(from).dir) : templateFiles(from);
  for (const [file, source] of files) {
    fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
    // Read and written, since copyFileSync cannot read the files inside a compiled binary.
    fs.writeFileSync(path.join(target, file), fs.readFileSync(source));
  }
  setTitle(demoPaths(name).config, title ?? name.charAt(0).toUpperCase() + name.slice(1));
  return target;
}

function startProject(root: string) {
  fs.mkdirSync(path.join(root, "demos"), { recursive: true });
  const ignore = path.join(root, ".gitignore");
  const lines = fs.existsSync(ignore) ? fs.readFileSync(ignore, "utf8").split("\n") : [];
  const missing = [".demoer/", "dist/"].filter((line) => !lines.includes(line));
  if (missing.length) fs.appendFileSync(ignore, `${lines.length && lines.at(-1) !== "" ? "\n" : ""}${missing.join("\n")}\n`);
}

function templateFiles(template: string) {
  if (!(TEMPLATES as readonly string[]).includes(template)) {
    const demos = listDemos();
    throw new CliError(`No template or demo is called ${template}. The templates are ${TEMPLATES.join(" and ")}${demos.length ? `, and the demos ${demos.join(", ")}` : ""}.`);
  }
  return bundleFiles(template as (typeof TEMPLATES)[number]);
}

/** A demo's files by their path in its folder, leaving out what git ignores, such as the binaries a build script put in image/bin/. */
function demoFiles(root: string, dir: string) {
  const git = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", dir], { cwd: root, encoding: "utf8" });
  const files =
    git.status === 0
      ? git.stdout.split("\0").filter(Boolean).map((file) => path.join(root, file))
      : fs
          .readdirSync(dir, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => path.join(entry.parentPath, entry.name));
  return new Map(files.filter((file) => fs.existsSync(file)).map((file) => [path.relative(dir, file), file]));
}

/** Replaces the title in place, keeping the rest of the file's formatting. */
function setTitle(file: string, title: string) {
  const text = fs.readFileSync(file, "utf8");
  const edited = text.replace(/("title"\s*:\s*)"(?:[^"\\]|\\.)*"/, (_, key) => key + JSON.stringify(title));
  if (JSON.parse(edited).title === title) return fs.writeFileSync(file, edited);
  fs.writeFileSync(file, `${JSON.stringify({ ...JSON.parse(text), title }, null, 2)}\n`);
}
