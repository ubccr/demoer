import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Command, InvalidArgumentError, Option } from "@commander-js/extra-typings";
import { demoPaths, distDir, requireDemos, resolveDemo, shown } from "../lib/demos";
import { CliError } from "../lib/errors";
import { count, seconds } from "../lib/text";

const DEMO = "the demo, optional when demos/ holds only one";
const SERVER_CONFIGS = "https://github.com/ubccr/demoer/tree/main/deploy";

function port(value: string) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new InvalidArgumentError("Give a port from 1 to 65535, or 0 for any free one.");
  return n;
}

function urlTemplate(value: string) {
  const url = URL.parse(value);
  // In the host, since a demo only works at the root of its own origin.
  if (!url?.hostname.includes("{name}") || !/^https?:$/.test(url.protocol))
    throw new InvalidArgumentError("Give an http or https URL with {name} in its host, such as https://{name}.demos.example.org/.");
  return value;
}

function folder(value: string) {
  if (!value) throw new InvalidArgumentError("Give a folder.");
  return path.resolve(value);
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
  .description("Check a demo, then write its site into dist/<demo>/, or <dir>/<demo>/ with --out; with --all, build every demo and an index page listing them")
  .argument("[demo]", DEMO)
  .option("--all", "build every demo, then write index.html beside them, a page linking to each one")
  .addOption(
    new Option("--url <template>", "where the index page links, with {name} for the demo's name; by default <name>.<the page's host>; implies --all").argParser(urlTemplate).implies({ all: true }),
  )
  .option("--out <dir>", "the folder to build into instead of dist/, such as the one a web server on this computer serves", folder)
  .option("--no-check", "build even when demoer check finds errors")
  .action(async (name, { all, url, out: outOption, check }) => {
    if (all && name !== undefined) throw new CliError(`--all and --url build every demo: leave out ${name}.`);
    const demos = all ? requireDemos() : [resolveDemo(name)];
    const [{ requireNoErrors }, { buildSite, requireReplaceable }, { renderIndexPage }, { finish }] = await Promise.all([
      import("../lib/check"),
      import("../lib/build"),
      import("../lib/index-page"),
      import("../lib/progress"),
    ]);
    if (check) requireNoErrors(demos, { index: all });
    const out = outOption ?? distDir();
    requireReplaceable(out, demos, all === true);
    const started = performance.now();
    // With --url the demos' hosts say nothing about where the index page is, so they get no link to it.
    for (const demo of demos) await buildSite(demo, out, { index: all && !url });
    const index = path.join(out, "index.html");
    if (all) writeFileSync(index, renderIndexPage(url));
    const built = all ? `${count(demos.length, "demo")} and ${shown(index)}` : `${shown(path.join(out, demos[0]))}/`;
    const next = outOption ? "Configs to serve it with nginx or Caddy" : "Copy dist/ with its file times kept (rsync -aS); configs to serve it with nginx or Caddy";
    finish(`Built ${built} in ${seconds(started)}. ${next}: ${SERVER_CONFIGS}`);
  });

export const preview = new Command("preview")
  .description("Serve a demo's built site from dist/<demo>/ at http://localhost:4173/; with --all, the index page there and each demo at <name>.localhost")
  .argument("[demo]", DEMO)
  .option("--all", "serve dist/index.html, and each demo on its own subdomain, as the nginx config does")
  .option("--port <port>", "the port to listen on", port, 4173)
  .option("--host <address>", "the address to listen on: 0.0.0.0 for every network", "localhost")
  .action(async (name, opts) => {
    if (opts.all && name !== undefined) throw new CliError("Give a demo or --all, not both.");
    const listen = { port: opts.port, hostname: opts.host };
    if (opts.all) {
      const dist = distDir();
      if (!existsSync(path.join(dist, "index.html"))) throw new CliError("dist/index.html is not built: run demoer build --all.");
      const { serveDist } = await import("../lib/server");
      const base = new URL(listening(serveDist(dist, listen), opts.host));
      return console.log(`Serving dist/index.html at ${base.href}, and each demo at ${base.protocol}//<name>.${base.host}/ (Ctrl-C stops).`);
    }
    const demo = resolveDemo(name);
    const out = demoPaths(demo).dist;
    if (!existsSync(out)) throw new CliError(`${shown(out)}/ is not built: run demoer build ${demo}.`);
    const { serveDir } = await import("../lib/server");
    const server = serveDir(out, listen);
    console.log(`Serving ${shown(out)}/ at ${listening(server, opts.host)} (Ctrl-C stops).`);
  });
