import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { demoPaths, resolveDemo, root } from "./demos";
import { CliError } from "./errors";

/** Copies the from demo's files to demos/name and sets its title; returns the new demo's folder. */
export function createDemo(name: string, { from, title }: { from: string; title?: string }) {
  if (!/^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(name)) {
    throw new CliError(`"${name}" can't name a demo: use lowercase letters, digits and hyphens, since it becomes the demo's subdomain.`);
  }
  const target = demoPaths(name).dir;
  if (fs.existsSync(target)) throw new CliError(`demos/${name} already exists.`);
  const source = demoPaths(resolveDemo(from)).dir;

  for (const file of sourceFiles(source)) {
    fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
    fs.copyFileSync(path.join(source, file), path.join(target, file));
  }
  setTitle(demoPaths(name).config, title ?? name.charAt(0).toUpperCase() + name.slice(1));
  return target;
}

/** The demo's files relative to its folder, leaving out what git ignores, such as the binaries a build script put in image/bin/. */
function sourceFiles(dir: string) {
  const git = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", dir], { cwd: root, encoding: "utf8" });
  if (git.status === 0) {
    return git.stdout
      .split("\0")
      .filter(Boolean)
      .map((file) => path.relative(dir, path.join(root, file)))
      .filter((file) => fs.existsSync(path.join(dir, file)));
  }
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)));
}

/** Replaces the title in place, keeping the rest of the file's formatting. */
function setTitle(file: string, title: string) {
  const text = fs.readFileSync(file, "utf8");
  const edited = text.replace(/("title"\s*:\s*)"(?:[^"\\]|\\.)*"/, (_, key) => key + JSON.stringify(title));
  if (JSON.parse(edited).title === title) return fs.writeFileSync(file, edited);
  fs.writeFileSync(file, `${JSON.stringify({ ...JSON.parse(text), title }, null, 2)}\n`);
}
