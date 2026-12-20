// Runs a command for one demo in demos/: bun scripts/demoer.mjs <command> [demo] [arguments for the tool].
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const [command, ...rest] = process.argv.slice(2);
const demos = readdirSync(`${root}demos`, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(`${root}demos/${entry.name}/demo.json`))
  .map((entry) => entry.name)
  .sort();

function fail(message) {
  console.error(message);
  process.exit(1);
}

const demo = rest[0] && !rest[0].startsWith("-") ? rest.shift() : demos.length === 1 ? demos[0] : undefined;
if (!demo) fail(`Name the demo: bun run ${command} <demo>, with one of: ${demos.join(", ")}.`);
if (!demos.includes(demo)) fail(`There is no demos/${demo}/demo.json. The demos are: ${demos.join(", ")}.`);

const images = "public/_demoer/images";
const bun = [process.execPath];
const commands = {
  image: () => [...bun, "scripts/image.mjs"],
  dev: () => [...bun, "--bun", "vite"],
  build: () => [...bun, "--bun", "vite", "build"],
  preview: () => [...bun, "--bun", "vite", "preview"],
  shell: () => {
    const { memoryMiB } = JSON.parse(readFileSync(`${root}demos/${demo}/demo.json`, "utf8"));
    const disk = `${images}/${demo}/disk.img`;
    if (!existsSync(disk)) fail(`No disk image for ${demo}: run bun run image ${demo} first.`);
    return [...bun, "node_modules/unkernel/dist/cli.mjs", "--distro", `${images}/debian.erofs`, "--data", disk, "--snapshot", "--mem", String(memoryMiB)];
  },
};
if (!commands[command]) fail(`Unknown command ${command}: use one of ${Object.keys(commands).join(", ")}.`);

const [program, ...args] = commands[command]();
const { status, error } = spawnSync(program, [...args, ...rest], { cwd: root, stdio: "inherit", env: { ...process.env, DEMO: demo } });
if (error) fail(error.message);
process.exit(status ?? 1);
