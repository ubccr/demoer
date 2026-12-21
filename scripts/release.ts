// Builds the web app, then compiles demoer into one binary per platform in .demoer/release/, with the app, the templates and the kernel inside it.
import fs from "node:fs";
import path from "node:path";
import { BUNDLES, type Bundle, bundleFiles, repo } from "../cli/lib/embedded";
import { sha256, sourceFiles } from "../cli/lib/files";
import { finish, outputLog, step } from "../cli/lib/progress";
import { mib } from "../cli/lib/text";

const TARGETS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"] as const;
const args = process.argv.slice(2);
const targets = args.length ? TARGETS.filter((target) => args.includes(target)) : TARGETS;
const unknown = args.find((arg) => !TARGETS.some((target) => target === arg));
if (unknown) throw new Error(`Unknown target ${unknown}: use ${TARGETS.join(", ")}.`);

const out = path.join(repo, ".demoer/release");

const building = outputLog("Building the web app");
const app = Bun.spawn([process.execPath, "run", "build:app"], { cwd: repo, stdout: "pipe", stderr: "pipe" });
const show = (stream: ReadableStream<Uint8Array>) => stream.pipeTo(new WritableStream({ write: building.write }));
const [status] = await Promise.all([app.exited, show(app.stdout), show(app.stderr)]);
if (status !== 0) {
  building.fail("Building the web app failed");
  process.exit(status);
}
building.done("Built the web app");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// Templates leave out what git ignores, such as files a demo's build script left in image/; the app is the build just made, which git ignores.
const files = (bundle: Bundle) => (bundle === "app" ? [...bundleFiles("app").keys()] : sourceFiles(path.join(repo, BUNDLES[bundle])));

const imports: string[] = [];
const bundles: string[] = [];
for (const bundle of Object.keys(BUNDLES) as Bundle[]) {
  const entries = files(bundle).map((file) => {
    const name = `f${imports.length}`;
    imports.push(`import ${name} from ${JSON.stringify(path.join(repo, BUNDLES[bundle], file))} with { type: "file" };`);
    return `${JSON.stringify(file)}: ${name}`;
  });
  bundles.push(`  ${bundle}: { ${entries.join(", ")} },`);
}
// The entry point exists only in memory: it imports every bundled file, so the compiler embeds them, then runs the CLI.
const entry = path.join(out, "entry.ts");
const version = process.env.DEMOER_VERSION?.replace(/^v/, "") || "dev";
const source = `${imports.join("\n")}\nglobalThis.__DEMOER_VERSION__ = ${JSON.stringify(version)};\nglobalThis.__DEMOER_EMBEDDED__ = {\n${bundles.join("\n")}\n};\nawait import(${JSON.stringify(path.join(repo, "cli/main.ts"))});\n`;

const sums: string[] = [];
for (const target of targets) {
  const binary = path.join(out, `demoer-${target}`);
  const compiling = step(`Compiling demoer-${target}`);
  try {
    await Bun.build({ entrypoints: [entry], files: { [entry]: source }, minify: true, compile: { target: `bun-${target}`, outfile: binary } });
  } catch (err) {
    compiling.fail(`Compiling demoer-${target} failed`);
    throw err;
  }
  compiling.done(`Compiled demoer-${target}`);
  sums.push(`${sha256(fs.readFileSync(binary))}  ${path.basename(binary)}`);
}
fs.writeFileSync(path.join(out, "SHA256SUMS"), `${sums.join("\n")}\n`);
const size = (target: string) => `${mib(fs.statSync(path.join(out, `demoer-${target}`)).size)} MB`;
finish(`Wrote ${targets.map((target) => `demoer-${target} (${size(target)})`).join(", ")} and SHA256SUMS to ${path.relative(repo, out)}/.`);
