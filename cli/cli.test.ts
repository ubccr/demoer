import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import unkernel from "unkernel/package.json" with { type: "json" };
import { sha256 } from "./lib/files";

const MAIN = path.join(import.meta.dirname, "main.ts");
let root: string;

// A Debian image in a cache of its own, so the tests neither download one nor depend on this computer's cache.
const env = () => ({ ...process.env, DEMOER_ROOT: root, UNKERNEL_CACHE_DIR: path.join(root, "cache") });

function demoer(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [MAIN, ...args], { cwd: root, env: env(), encoding: "utf8" });
  return { status, out: stdout + stderr };
}

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
}

const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

const CONFIG = {
  title: "Alpha",
  memoryMiB: 1024,
  terminals: [{ title: "Shell" }, { title: "Log", command: ["tail", "-F", "/var/log/x"], readOnly: true }],
  app: { title: "Site", port: 80, path: "/" },
};

const SETUP = "#!/bin/sh\n";

/** A valid demo: two pages linking to each other, a setup script and an image built from it. */
function makeDemo(name = "alpha") {
  write(`demos/${name}/demo.json`, `${JSON.stringify(CONFIG, null, 2)}\n`);
  write(`demos/${name}/pages/1.md`, "# One\n\nSee [the next page](#2).\n");
  write(`demos/${name}/pages/2.md`, "# Two\n\nBack to [the start](#1). ![Diagram](diagram.png)\n");
  write(`demos/${name}/pages/diagram.png`, "png");
  write(`demos/${name}/image/setup.sh`, SETUP);
  write(`.demoer/images/${name}/disk.img`, "");
  write(`.demoer/images/${name}/sources.json`, JSON.stringify({ "setup.sh": { size: SETUP.length, mtimeMs: 0, sha256: sha256(SETUP) } }));
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "demoer-cli-"));
  write(`cache/v${unkernel.version}/debian.erofs`, "debian");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test("--version prints dev when run from source", () => {
  expect(demoer("--version")).toEqual({ status: 0, out: "dev\n" });
});

test("licenses prints Demoer's license and those of the software in it", () => {
  const { status, out } = demoer("licenses");
  expect(status).toBe(0);
  for (const text of ["Version 3, 29 June 2007", "Version 2, June 1991", `unkernel ${unkernel.version} (MIT AND GPL-2.0-only)`, "SIL OPEN FONT LICENSE", "commander ", "shadcn/ui (MIT)"])
    expect(out).toContain(text);
});

describe("check", () => {
  test("passes a valid demo", () => {
    makeDemo();
    const { status, out } = demoer("check");
    expect(out).toContain("Checked alpha: 0 errors, 0 warnings.");
    expect(status).toBe(0);
  });

  test("reports demo.json problems with their line", () => {
    makeDemo();
    write("demos/alpha/demo.json", JSON.stringify({ ...CONFIG, terminals: [{ title: "Shell", readonly: true }], app: { title: "", port: 70000, path: "/" } }, null, 2));
    const { status, out } = demoer("check", "alpha");
    expect(out).toMatch(/demos\/alpha\/demo\.json:7: error: terminals\.0\.readonly: .*\(did you mean "readOnly"\?\)/);
    expect(out).toMatch(/demo\.json:11: error: app\.title: /);
    expect(out).toMatch(/demo\.json:12: error: app\.port: /);
    expect(status).toBe(1);
  });

  test("reports page numbering, links and images", () => {
    makeDemo();
    write("demos/alpha/pages/4.md", "# Four\n\n[Nowhere](#9) [an anchor](#setup) [a file](notes.txt) ![Missing](missing.png) ![Nested](img/x.png)\n");
    write("demos/alpha/pages/intro.md", "# Intro\n");
    write(
      "demos/alpha/pages/3.md",
      "```sh\n# install it\n```\n\nThree\n=====\n\n`[not a link](#99)`\n\n    [indented code](#99)\n\n```\n[also not a link](#99)\n```\n\nSee [the end][end].\n\n[end]: #98\n",
    );
    const { status, out } = demoer("check");
    expect(out).toContain("demos/alpha/pages/intro.md: error: pages are named by their number");
    expect(out).toContain("demos/alpha/pages/4.md:3: error: #9 links to a page that does not exist; the guide has 4");
    expect(out).toContain("pages/4.md:3: error: #setup opens page 1");
    expect(out).toContain("pages/4.md:3: error: notes.txt: only images are given a built URL");
    expect(out).toContain("pages/4.md:3: error: missing.png: no such file in pages/");
    expect(out).toContain("pages/4.md:3: error: img/x.png: the build only includes images directly in pages/");
    expect(out).toContain("pages/3.md:16: error: #98 links to a page that does not exist");
    expect(out).not.toContain('pages/3.md: warning: no "# " heading');
    expect(out).not.toContain("#99");
    expect(status).toBe(1);
  });

  test("reports gaps in the numbering", () => {
    makeDemo();
    write("demos/alpha/pages/5.md", "# Five\n");
    expect(demoer("check").out).toContain("pages must be numbered from 1 without gaps; missing 3.md, 4.md");
  });

  test("reports a missing image as an error and an outdated one as a warning", () => {
    makeDemo();
    makeDemo("beta");
    fs.rmSync(path.join(root, ".demoer/images/alpha/disk.img"));
    write("demos/beta/image/setup.sh", "#!/bin/sh\necho changed\n");
    const { status, out } = demoer("check");
    expect(out).toContain(".demoer/images/alpha/disk.img: error: not built: run demoer image alpha");
    expect(out).toContain(".demoer/images/beta/disk.img: warning: demos/beta/image/setup.sh changed since it was built");
    expect(out).toContain("Checked 2 demos: 1 error, 1 warning.");
    expect(status).toBe(1);
  });
});

test("build refuses a demo with errors", () => {
  makeDemo();
  write("demos/alpha/pages/1.md", "# One\n\n[Nowhere](#7)\n");
  const { status, out } = demoer("build", "alpha");
  expect(out).toContain("#7 links to a page that does not exist");
  expect(out).toContain("Not built, because of 1 error: fix them, or build anyway with --no-check.");
  expect(status).toBe(1);
});

describe("add", () => {
  test("copies a demo, leaving out what git ignores, and sets the title", () => {
    makeDemo();
    write("demos/alpha/demo.json", `${JSON.stringify({ ...CONFIG, description: "About alpha" }, null, 2)}\n`);
    write("demos/alpha/image/bin/big", "binary");
    write("demos/alpha/image/.gitignore", "bin/\n");
    spawnSync("git", ["init", "-q"], { cwd: root });
    const { status, out } = demoer("add", "my-demo", "--from", "alpha", "--title", 'Say "hi"');
    expect(out).toContain("Created demos/my-demo from alpha.");
    expect(status).toBe(0);
    expect(JSON.parse(read("demos/my-demo/demo.json"))).toEqual({ ...CONFIG, title: 'Say "hi"' });
    expect(read("demos/my-demo/demo.json")).toBe(`${JSON.stringify({ ...CONFIG, title: 'Say "hi"' }, null, 2)}\n`);
    expect(read("demos/my-demo/pages/1.md")).toBe(read("demos/alpha/pages/1.md"));
    expect(fs.existsSync(path.join(root, "demos/my-demo/image/setup.sh"))).toBe(true);
    expect(fs.existsSync(path.join(root, "demos/my-demo/image/bin/big"))).toBe(false);
  });

  test("starts a project from a template in a folder without one", () => {
    fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/");
    const { status, out } = demoer("add", "intro", "--from", "blank");
    expect(out).toContain("Created demos/intro from blank.");
    expect(status).toBe(0);
    expect(read(".gitignore")).toBe("node_modules/\n.demoer/\ndist/\n");
    expect(JSON.parse(read("demos/intro/demo.json")).title).toBe("Intro");
    expect(demoer("check").out).toContain("Checked intro: 1 error, 0 warnings.");
    expect(demoer("add", "x", "--from", "nope").out).toContain("No template or demo is called nope. The templates are nginx and blank, and the demos intro.");
  });

  test("refuses a name that exists or cannot be a subdomain", () => {
    makeDemo();
    expect(demoer("add", "alpha", "--from", "alpha").out).toContain("demos/alpha already exists.");
    expect(demoer("new", "My_Demo", "--from", "alpha").out).toContain("use lowercase letters, digits and hyphens");
  });
});

test("ls lists each demo's title, pages, app and image, also as JSON", () => {
  makeDemo();
  makeDemo("beta");
  fs.rmSync(path.join(root, ".demoer/images/beta/disk.img"));
  write("demos/gamma/demo.json", '{ "title": 3 }');
  expect(demoer("ls").out).toBe(
    [
      "3 demos in demos/",
      "",
      "NAME   TITLE                 PAGES  APP       IMAGE",
      "alpha  Alpha                     2  Site :80  built just now, 0 MiB",
      "beta   Alpha                     2  Site :80  not built: run demoer image beta",
      "gamma  demo.json has errors      0  -         not built: run demoer image gamma",
      "",
    ].join("\n"),
  );
  write("demos/alpha/demo.json", JSON.stringify({ ...CONFIG, description: "About alpha" }));
  const [alpha, , gamma] = JSON.parse(demoer("list", "--json").out);
  expect(alpha).toMatchObject({ name: "alpha", title: "Alpha", description: "About alpha", pages: 2, terminals: 2, app: { title: "Site", port: 80 }, image: { state: "built", usedMiB: 0 } });
  expect(gamma).toEqual({ name: "gamma", pages: 0, image: { state: "missing" } });
});

test("suggests a command for a typo", () => {
  const { status, out } = demoer("chek");
  expect(out).toContain("(Did you mean check?)");
  expect(status).toBe(1);
});

test("asks for the demo when there are several", () => {
  makeDemo();
  makeDemo("beta");
  expect(demoer("check", "gamma").out).toContain("There is no demos/gamma/demo.json. The demos are: alpha, beta.");
  expect(demoer("image").out).toContain("Name the demo, one of: alpha, beta.");
});

test("finds the project from a folder inside it", () => {
  makeDemo();
  const { DEMOER_ROOT, ...rest } = env();
  const { stdout } = spawnSync(process.execPath, [MAIN, "list"], { cwd: path.join(root, "demos/alpha/pages"), env: rest, encoding: "utf8" });
  expect(stdout).toStartWith("1 demo in ../../../demos/\n");
  expect(stdout).toContain("alpha  Alpha      2  Site :80  built");
});

describe("image --all", () => {
  test("leaves images that are up to date alone", () => {
    makeDemo();
    makeDemo("beta");
    expect(demoer("image", "--all")).toEqual({ status: 0, out: "alpha: up to date\nbeta: up to date\n0 images built, 2 up to date.\n" });
  });

  test("goes on after a failed build and lists the failures", () => {
    for (const name of ["alpha", "beta", "gamma"]) makeDemo(name);
    // A missing setup.sh fails before a machine boots, so the test needs no real Debian image.
    for (const name of ["alpha", "gamma"]) fs.rmSync(path.join(root, `demos/${name}/image/setup.sh`));
    fs.rmSync(path.join(root, ".demoer/images/gamma/disk.img"));
    const { status, out } = demoer("image", "--all");
    for (const name of ["alpha", "gamma"]) expect(out).toContain(`demos/${name}/image/setup.sh is missing.`);
    expect(out).toContain("beta: up to date\n");
    expect(out).toContain("0 images built, 1 up to date, 2 failed: alpha, gamma.");
    expect(status).toBe(1);
  });

  test("takes neither a demo nor --debug", () => {
    makeDemo();
    expect(demoer("image", "alpha", "--all")).toEqual({ status: 1, out: "Give a demo or --all, not both.\n" });
    expect(demoer("image", "--all", "--debug")).toMatchObject({ status: 1, out: expect.stringContaining("name the demo instead of --all") });
  });
});

describe("image sources", () => {
  test("judge an image by the content it was built from, not by file times", async () => {
    makeDemo();
    write("demos/alpha/image/data.txt", "data");
    process.env.DEMOER_ROOT = root;
    const { imageState, saveSources, snapshotSources } = await import("./lib/sources");
    saveSources("alpha", snapshotSources("alpha"));
    const later = new Date(Date.now() + 120_000);
    fs.utimesSync(path.join(root, "demos/alpha/image/setup.sh"), later, later);
    expect(imageState("alpha")).toEqual({ state: "built" });
    write("demos/alpha/image/setup.sh", "#!/bin/sh\necho changed\n");
    expect(imageState("alpha")).toMatchObject({ state: "stale", change: "changed" });
    write("demos/alpha/image/setup.sh", "#!/bin/sh\n");
    fs.rmSync(path.join(root, "demos/alpha/image/data.txt"));
    expect(imageState("alpha")).toMatchObject({ state: "stale", change: "removed" });
    write("demos/alpha/image/data.txt", "data");
    write("demos/alpha/image/extra.txt", "new");
    expect(imageState("alpha")).toMatchObject({ state: "stale", change: "added" });
    delete process.env.DEMOER_ROOT;
  });
});

describe("build", () => {
  test("finds the Debian image where fetchDistro keeps it for a release URL", () => {
    makeDemo();
    fs.rmSync(path.join(root, "cache"), { recursive: true });
    const tag = `url-${sha256(`https://github.com/pithings/unkernel/releases/download/v${unkernel.version}/`).slice(0, 12)}`;
    write(`cache/${tag}/debian.erofs`, "debian from the URL cache");
    expect(demoer("build", "alpha").status).toBe(0);
    expect(read("dist/alpha/_demoer/images/debian.erofs")).toBe("debian from the URL cache");
  });

  test("writes the app with the demo in its page, the page images and both disk images", () => {
    makeDemo();
    makeDemo("beta");
    write("demos/alpha/pages/2.md", "# Two\n\n![Diagram](diagram.png) </script>, grep '^\\s*$' and $` stay text\n");
    write("dist/alpha/_demoer/images/beta/disk.img", "stale");
    const disk = path.join(root, ".demoer/images/alpha/disk.img");
    fs.truncateSync(disk, 1 << 30);
    const { status, out } = demoer("build", "alpha");
    expect(out).toContain("Built dist/alpha/");
    expect(status).toBe(0);

    const index = read("dist/alpha/_demoer/index.html");
    const json = index.match(/<script type="application\/json" id="demoer-content">(.*?)<\/script>/)?.[1] ?? "";
    expect(JSON.parse(json)).toEqual({
      name: "alpha",
      config: CONFIG,
      pages: [
        { title: "One", markdown: read("demos/alpha/pages/1.md") },
        { title: "Two", markdown: read("demos/alpha/pages/2.md") },
      ],
    });
    expect(index).toContain("<title>Alpha</title>");
    expect(new TextDecoder().decode(Bun.gunzipSync(fs.readFileSync(path.join(root, "dist/alpha/_demoer/index.html.gz"))))).toBe(index);
    expect(read("dist/alpha/_demoer/content/diagram.png")).toBe("png");
    expect(read("dist/alpha/_demoer/images/debian.erofs")).toBe("debian");
    expect(fs.existsSync(path.join(root, "dist/alpha/sw.js"))).toBe(true);
    expect(fs.existsSync(path.join(root, "dist/alpha/_demoer/images/beta"))).toBe(false);

    const copy = fs.statSync(path.join(root, "dist/alpha/_demoer/images/alpha/disk.img"));
    expect(copy.size).toBe(1 << 30);
    expect(copy.blocks).toBe(0);
    expect(copy.ino).toBe(fs.statSync(disk).ino);
    expect(Math.floor(copy.mtimeMs / 1000)).toBe(Math.floor(fs.statSync(disk).mtimeMs / 1000));
  });
});

describe("build --out", () => {
  const stat = (file: string) => fs.statSync(path.join(root, file));
  const DISK = "alpha/_demoer/images/alpha/disk.img";

  test("builds into the folder instead of dist/, and keeps an unchanged disk's file", () => {
    makeDemo();
    write("srv/other/keep.txt", "keep");
    const { status, out } = demoer("build", "--all", "--out", "srv");
    expect(out).toContain("Built 1 demo and srv/index.html");
    expect(status).toBe(0);
    expect(fs.existsSync(path.join(root, "dist"))).toBe(false);
    const { ino, mtimeMs } = stat(`srv/${DISK}`);

    write("demos/alpha/pages/1.md", "# Edited\n\n[Next](#2)\n");
    write("srv/alpha/stale.txt", "stale");
    expect(demoer("build", "--all", "--out", "srv").status).toBe(0);
    expect(read("srv/alpha/_demoer/index.html")).toContain("# Edited");
    expect(stat(`srv/${DISK}`)).toMatchObject({ ino, mtimeMs });
    expect(fs.existsSync(path.join(root, "srv/alpha/stale.txt"))).toBe(false);
    expect(fs.readdirSync(path.join(root, "srv")).sort()).toEqual(["alpha", "index.html", "other"]);
    expect(read("srv/other/keep.txt")).toBe("keep");
  });

  test("replaces nothing that demoer did not build", () => {
    makeDemo();
    makeDemo("beta");
    write("srv/beta/notes.txt", "mine");
    expect(demoer("build", "--all", "--out", "srv")).toMatchObject({ status: 1, out: expect.stringContaining("srv/beta was not built by demoer") });
    expect(fs.readdirSync(path.join(root, "srv"))).toEqual(["beta"]);
    expect(read("srv/beta/notes.txt")).toBe("mine");

    write("www/index.html", "<h1>My site</h1>");
    expect(demoer("build", "--all", "--out", "www")).toMatchObject({ status: 1, out: expect.stringContaining("www/index.html was not built by demoer") });
    expect(read("www/index.html")).toBe("<h1>My site</h1>");
    expect(demoer("build", "alpha", "--out", "").out).toContain("Give a folder.");
  });

  test("keeps the old site when a build fails", () => {
    makeDemo();
    expect(demoer("build", "alpha", "--out", "srv").status).toBe(0);
    const before = read("srv/alpha/_demoer/index.html");
    write("demos/alpha/demo.json", "{");
    expect(demoer("build", "alpha", "--no-check", "--out", "srv").status).toBe(1);
    expect(read("srv/alpha/_demoer/index.html")).toBe(before);
    expect(fs.readdirSync(path.join(root, "srv"))).toEqual(["alpha"]);
  });

  const shm = "/dev/shm";
  const otherFileSystem = fs.existsSync(shm) && fs.statSync(shm).dev !== fs.statSync(os.tmpdir()).dev;
  test.skipIf(!otherFileSystem)("copies the disk to another file system, sparse and only when it changed", () => {
    makeDemo();
    const disk = path.join(root, ".demoer/images/alpha/disk.img");
    const fd = fs.openSync(disk, "r+");
    fs.writeSync(fd, "start", 0);
    fs.writeSync(fd, "middle", (1 << 27) + 5);
    fs.ftruncateSync(fd, (1 << 28) + 100);
    fs.closeSync(fd);
    fs.utimesSync(disk, 1_700_000_000, 1_700_000_000);
    const out = fs.mkdtempSync(path.join(shm, "demoer-cli-"));
    try {
      const copy = path.join(out, DISK);
      expect(demoer("build", "alpha", "--out", out)).toMatchObject({ status: 0, out: expect.stringContaining(`Copying disk.img to ${path.dirname(copy)}/`) });
      const first = fs.statSync(copy);
      expect(first).toMatchObject({ size: (1 << 28) + 100, mtimeMs: 1_700_000_000_000 });
      expect(first.blocks * 512).toBeLessThan(1 << 20);
      expect(fs.readFileSync(copy).equals(fs.readFileSync(disk))).toBe(true);

      expect(demoer("build", "alpha", "--out", out).out).not.toContain("Copying");
      expect(fs.statSync(copy).ino).toBe(first.ino);

      fs.utimesSync(disk, 1_700_000_100, 1_700_000_100);
      expect(demoer("build", "alpha", "--out", out).out).toContain("Copying disk.img");
      expect(fs.statSync(copy).mtimeMs).toBe(1_700_000_100_000);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
});

describe("build --all", () => {
  const linksToIndex = (demo: string) => read(`dist/${demo}/_demoer/index.html`).includes('"index":true}</script>');
  const items = (html: string) =>
    [...html.matchAll(/<a (data-demo|href)="([^"]+)"><span class="title">([^<]*)<\/span>(?:<span class="description">([^<]*)<\/span>)?/g)].map((m) => m.slice(1) as (string | undefined)[]);

  test("builds every demo and an index page with demos/index.md's heading and introduction", () => {
    makeDemo();
    makeDemo("beta");
    write("demos/beta/demo.json", JSON.stringify({ ...CONFIG, title: "Beta <b>", description: "Second & last" }));
    write("demos/index.md", "Before.\n\n# Our *demos*\n\nTry [one](https://example.org/) <kbd>now</kbd>.\n");
    const { status, out } = demoer("build", "--all");
    expect(out).toContain("Built 2 demos and dist/index.html");
    expect(status).toBe(0);
    expect(fs.existsSync(path.join(root, "dist/alpha/_demoer/index.html"))).toBe(true);
    expect(fs.existsSync(path.join(root, "dist/beta/_demoer/index.html"))).toBe(true);
    expect(read("dist/alpha/_demoer/licenses.txt")).toContain("GNU GENERAL PUBLIC LICENSE");
    expect(linksToIndex("alpha")).toBe(true);

    const index = read("dist/index.html");
    expect(index).toContain("<title>Our demos</title>");
    expect(index).toContain('<p>Before.</p>\n<h1>Our <em>demos</em></h1>\n<p>Try <a href="https://example.org/">one</a> <kbd>now</kbd>.</p>');
    expect(items(index)).toEqual([
      ["data-demo", "alpha", "Alpha", undefined],
      ["data-demo", "beta", "Beta &lt;b&gt;", "Second &amp; last"],
    ]);
  });

  test("links to the --url pattern, and is headed Demos without demos/index.md", () => {
    makeDemo();
    expect(demoer("build", "--url", "https://{name}-demo.example.org/").status).toBe(0);
    const index = read("dist/index.html");
    expect(index).toContain("<h1>Demos</h1>");
    expect(items(index)).toEqual([["href", "https://alpha-demo.example.org/", "Alpha", undefined]]);
    expect(linksToIndex("alpha")).toBe(false);

    for (const url of ["https://demo.example.org/", "https://example.org/{name}/", "file:///{name}", "{name}"]) {
      expect(demoer("build", "--url", url).out).toContain("Give an http or https URL with {name} in its host");
    }
    expect(demoer("build", "alpha", "--url", "https://{name}.example.org/").out).toContain("--all and --url build every demo: leave out alpha.");
  });

  test("builds nothing when a demo or demos/index.md has errors", () => {
    makeDemo();
    makeDemo("beta");
    fs.rmSync(path.join(root, "demos/beta/pages/1.md"));
    write("demos/index.md", "No heading, and [a link](#2) and ![an image](logo.png).\n");
    const { status, out } = demoer("build", "--all");
    expect(out).toContain('demos/index.md: warning: no "# " heading');
    expect(out).toContain("demos/index.md:1: error: #2: the build copies nothing beside the index page");
    expect(out).toContain("demos/index.md:1: error: logo.png: the build copies nothing beside the index page");
    expect(out).toContain("Not built, because of 3 errors: fix them, or build anyway with --no-check.");
    expect(status).toBe(1);
    expect(fs.existsSync(path.join(root, "dist"))).toBe(false);

    expect(demoer("check").out).toContain("Checked 2 demos: 3 errors, 1 warning.");
    expect(demoer("check", "alpha").out).toContain("Checked alpha: 0 errors, 0 warnings.");
  });

  test("preview --all serves the index page on the bare host and each demo on its subdomain", async () => {
    makeDemo();
    expect(demoer("build", "--all").status).toBe(0);
    const server = Bun.spawn([process.execPath, MAIN, "preview", "--all", "--port", "0"], { cwd: root, env: env(), stdout: "pipe", stderr: "inherit" });
    try {
      const reader = server.stdout.getReader();
      let printed = "";
      while (!printed.includes("Ctrl-C")) printed += new TextDecoder().decode((await reader.read()).value);
      expect(printed).toMatch(/Serving dist\/index\.html at http:\/\/localhost:\d+\/, and each demo at http:\/\/<name>\.localhost:\d+\/ /);
      const base = new URL(printed.match(/at (http:\/\/\S+?\/),/)![1]);
      const get = (host: string, pathname: string) => fetch(new URL(pathname, base), { headers: { Host: `${host}:${base.port}` } });

      expect(await (await get("localhost", "/")).text()).toBe(read("dist/index.html"));
      for (const file of ["/index.html", "/alpha/_demoer/"]) expect((await get("localhost", file)).status).toBe(404);
      expect(await (await get("alpha.localhost", "/_demoer/")).text()).toBe(read("dist/alpha/_demoer/index.html"));
      expect(await (await get("alpha.localhost", "/some/app/path")).text()).toBe(read("dist/alpha/index.html"));
      expect((await get("beta.localhost", "/_demoer/")).status).toBe(404);
    } finally {
      server.kill();
      await server.exited;
    }
  });
});

describe("serve", () => {
  test("serves the demo with ETags and byte ranges, sends changed pages to open pages and warns of a stale image", async () => {
    makeDemo();
    fs.truncateSync(path.join(root, ".demoer/images/alpha/disk.img"), 4096);
    const server = Bun.spawn([process.execPath, MAIN, "serve", "--port", "0"], { cwd: root, env: env(), stdout: "pipe", stderr: "inherit" });
    try {
      const reader = server.stdout.getReader();
      let printed = "";
      while (!printed.includes("Ctrl-C")) printed += new TextDecoder().decode((await reader.read()).value);
      const base = printed.match(/at (http:\/\/\S+?)\/? /)![1];

      const page = await (await fetch(`${base}/_demoer/`)).text();
      expect(page).toContain(`"markdown":"# One`);
      expect(page).toContain("/_demoer/live");

      const whole = await fetch(`${base}/_demoer/images/alpha/disk.img`);
      const etag = whole.headers.get("etag")!;
      expect(etag).toMatch(/^"[0-9a-f]+-1000"$/);
      await whole.body?.cancel();
      const part = await fetch(`${base}/_demoer/images/alpha/disk.img`, { headers: { Range: "bytes=1024-2047" } });
      expect([part.status, part.headers.get("content-range"), (await part.arrayBuffer()).byteLength]).toEqual([206, "bytes 1024-2047/4096", 1024]);
      expect((await fetch(`${base}/_demoer/images/alpha/disk.img`, { headers: { "If-None-Match": etag } })).status).toBe(304);
      expect(await (await fetch(`${base}/_demoer/content/diagram.png`)).text()).toBe("png");
      expect((await fetch(`${base}/_demoer/content/1.md`)).status).toBe(404);

      const live = (await fetch(`${base}/_demoer/live`)).body!.getReader();
      let events = "";
      while (!events.includes("event: hello")) events += new TextDecoder().decode((await live.read()).value);
      write("demos/alpha/pages/1.md", "# Changed\n");
      while (!events.includes("event: content")) events += new TextDecoder().decode((await live.read()).value);
      expect(events).toContain(`"title":"Changed"`);

      write("demos/alpha/demo.json", '{ "title": "Alpha", "memoryMiB": "lots", "terminals": [] }');
      await Bun.sleep(300);
      const broken = await fetch(`${base}/_demoer/`);
      expect(broken.status).toBe(500);
      expect(await broken.text()).toContain("memoryMiB: Invalid input");
      write("demos/alpha/demo.json", `${JSON.stringify(CONFIG, null, 2)}\n`);
      while (!events.includes("event: reload")) events += new TextDecoder().decode((await live.read()).value);
      expect(events.match(/event: reload/g)).toHaveLength(1);
      await live.cancel();

      write("demos/alpha/image/setup.sh", "#!/bin/sh\necho changed\n");
      const later = new Date(Date.now() + 120_000);
      fs.utimesSync(path.join(root, "demos/alpha/image/setup.sh"), later, later);
      while (!printed.includes("rebuild it")) printed += new TextDecoder().decode((await reader.read()).value);
      expect(printed).toContain(".demoer/images/alpha/disk.img: demos/alpha/image/setup.sh changed since it was built: run demoer image alpha to rebuild it.");
    } finally {
      server.kill();
      await server.exited;
    }
  });
});
