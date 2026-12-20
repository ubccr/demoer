// Builds the web app, then compiles demoer into one binary per platform in .demoer/release/, with the app, the templates and the kernel inside it.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BUNDLES, bundleFiles, repo } from "../cli/lib/embedded";
import { sourceFiles } from "../cli/lib/files";
import { finish, showOutput, step } from "../cli/lib/progress";

const TARGETS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"];
const targets = process.argv.slice(2).length ? process.argv.slice(2) : TARGETS;
for (const target of targets) if (!TARGETS.includes(target)) throw new Error(`Unknown target ${target}: use ${TARGETS.join(", ")}.`);

const out = path.join(repo, ".demoer/release");
/** Runs a command under a spinner, showing its output only if it fails. */
async function run(text: string, done: string, command: string[]) {
  const spinner = step(text);
  const proc = Bun.spawn(command, { cwd: repo, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, status] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (status === 0) return spinner.done(done);
  spinner.fail(`${text} failed`);
  showOutput(`${stdout}${stderr}`.trimEnd().split("\n"));
  process.exit(status);
}

await run("Building the web app", "Built the web app", [process.execPath, "run", "build:app"]);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// Templates leave out what git ignores, such as files a demo's build script left in image/; the app is the build just made, which git ignores.
const files = (bundle: keyof typeof BUNDLES) => (bundle === "app" ? [...bundleFiles("app").keys()] : sourceFiles(path.join(repo, BUNDLES[bundle])));

const imports: string[] = [];
const bundles: string[] = [];
for (const bundle of Object.keys(BUNDLES) as (keyof typeof BUNDLES)[]) {
  const entries = files(bundle).map((file) => {
    const name = `f${imports.length}`;
    imports.push(`import ${name} from ${JSON.stringify(path.relative(out, path.join(repo, BUNDLES[bundle], file)))} with { type: "file" };`);
    return `${JSON.stringify(file.split(path.sep).join("/"))}: ${name}`;
  });
  bundles.push(`  ${bundle}: { ${entries.join(", ")} },`);
}
const entry = path.join(out, "entry.ts");
fs.writeFileSync(entry, `${imports.join("\n")}\nglobalThis.__DEMOER_EMBEDDED__ = {\n${bundles.join("\n")}\n};\nawait import(${JSON.stringify(path.relative(out, path.join(repo, "cli/main.ts")))});\n`);

const sums: string[] = [];
for (const target of targets) {
  const binary = path.join(out, `demoer-${target}`);
  await run(`Compiling demoer-${target}`, `Compiled demoer-${target}`, [process.execPath, "build", "--compile", "--minify", `--target=bun-${target}`, entry, "--outfile", binary]);
  sums.push(`${createHash("sha256").update(fs.readFileSync(binary)).digest("hex")}  ${path.basename(binary)}`);
}
fs.writeFileSync(path.join(out, "SHA256SUMS"), `${sums.join("\n")}\n`);
fs.rmSync(entry);
const size = (t: string) => `${Math.round(fs.statSync(path.join(out, `demoer-${t}`)).size / 2 ** 20)} MB`;
finish(`Wrote ${targets.map((t) => `demoer-${t} (${size(t)})`).join(", ")} and SHA256SUMS to ${path.relative(repo, out)}/.`);
