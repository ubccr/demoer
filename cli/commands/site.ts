import { Command, InvalidArgumentError } from "@commander-js/extra-typings";
import { existsSync } from "node:fs";
import { demoPaths, resolveDemo, shown } from "../lib/demos";
import { CliError } from "../lib/errors";

const DEMO = "the demo, optional when demos/ holds only one";
const NGINX_CONFIG = "https://github.com/ubccr/demoer/blob/main/deploy/nginx.conf";

function port(value: string) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new InvalidArgumentError("Give a port from 1 to 65535, or 0 for any free one.");
  return n;
}

function listening(server: { url: URL }, hostname: string) {
  const local = new URL(server.url);
  if (hostname === "0.0.0.0") local.hostname = "localhost";
  return local.href;
}

export const serve = new Command("serve")
  .description("Serve a demo at http://localhost:5173/, updating the page as you edit it")
  .argument("[demo]", DEMO)
  .option("--port <port>", "the port to listen on", port, 5173)
  .option("--host <address>", "the address to listen on: 0.0.0.0 for every network", "localhost")
  .action(async (name, opts) => {
    const demo = resolveDemo(name);
    // Imported as each command runs, so the others start without loading the server, the Markdown parser or clack.
    const [{ checkDemo, formatProblem }, { serveDemo }] = await Promise.all([import("../lib/check"), import("../lib/server")]);
    for (const problem of checkDemo(demo)) console.log(formatProblem(problem));
    const server = serveDemo(demo, { port: opts.port, hostname: opts.host });
    console.log(`Serving ${demo} at ${listening(server, opts.host)} (Ctrl-C stops). Open pages update when you change its pages or demo.json.`);
  });

export const build = new Command("build")
  .description("Check a demo, then write its site into dist/<demo>/")
  .argument("[demo]", DEMO)
  .option("--no-check", "build even when demoer check finds errors")
  .action(async (name, { check }) => {
    const demo = resolveDemo(name);
    const [{ requireNoErrors }, { buildSite }, { finish }] = await Promise.all([import("../lib/check"), import("../lib/build"), import("../lib/progress")]);
    if (check) requireNoErrors(demo);
    const started = performance.now();
    const out = await buildSite(demo);
    finish(`Built ${shown(out)}/ in ${((performance.now() - started) / 1000).toFixed(1)}s. Copy it with its file times kept (rsync -aS); an nginx config for it: ${NGINX_CONFIG}`);
  });

export const preview = new Command("preview")
  .description("Serve a demo's built site from dist/<demo>/ at http://localhost:4173/")
  .argument("[demo]", DEMO)
  .option("--port <port>", "the port to listen on", port, 4173)
  .option("--host <address>", "the address to listen on: 0.0.0.0 for every network", "localhost")
  .action(async (name, opts) => {
    const demo = resolveDemo(name);
    const out = demoPaths(demo).dist;
    if (!existsSync(out)) throw new CliError(`${shown(out)}/ is not built: run demoer build ${demo}.`);
    const { serveDir } = await import("../lib/server");
    const server = serveDir(out, { port: opts.port, hostname: opts.host });
    console.log(`Serving ${shown(out)}/ at ${listening(server, opts.host)} (Ctrl-C stops).`);
  });
