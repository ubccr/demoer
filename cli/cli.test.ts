import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MAIN = path.join(import.meta.dirname, "main.ts");
let root: string;

function demoer(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [MAIN, ...args], { cwd: root, env: { ...process.env, DEMOER_ROOT: root }, encoding: "utf8" });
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

/** A valid demo: two pages linking to each other, a setup script and a built image. */
function makeDemo(name = "alpha") {
  write(`demos/${name}/demo.json`, `${JSON.stringify(CONFIG, null, 2)}\n`);
  write(`demos/${name}/pages/1.md`, "# One\n\nSee [the next page](#2).\n");
  write(`demos/${name}/pages/2.md`, "# Two\n\nBack to [the start](#1). ![Diagram](diagram.png)\n");
  write(`demos/${name}/pages/diagram.png`, "png");
  write(`demos/${name}/image/setup.sh`, "#!/bin/sh\n");
  write(`public/_demoer/images/${name}/disk.img`, "");
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(root, `public/_demoer/images/${name}/disk.img`), later, later);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "demoer-cli-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("check", () => {
  test("passes a valid demo", () => {
    makeDemo();
    const { status, out } = demoer("check");
    expect(out).toContain("Checked alpha: 0 errors, 0 warnings.");
    expect(status).toBe(0);
  });

  test("reports demo.json problems with their line", () => {
    makeDemo();
    write(
      "demos/alpha/demo.json",
      JSON.stringify({ ...CONFIG, terminals: [{ title: "Shell", readonly: true }], app: { ...CONFIG.app, port: 70000 } }, null, 2),
    );
    const { status, out } = demoer("check", "alpha");
    expect(out).toMatch(/demos\/alpha\/demo\.json:\d+: error: terminals\.0\.readonly: .*\(did you mean "readOnly"\?\)/);
    expect(out).toMatch(/demo\.json:\d+: error: app\.port: /);
    expect(status).toBe(1);
  });

  test("reports page numbering, links and images", () => {
    makeDemo();
    write("demos/alpha/pages/4.md", "# Four\n\n[Nowhere](#9) [an anchor](#setup) [a file](notes.txt) ![Missing](missing.png) ![Nested](img/x.png)\n");
    write("demos/alpha/pages/intro.md", "# Intro\n");
    write("demos/alpha/pages/3.md", "```sh\n# install it\n```\n\n# Three\n\n`[not a link](#99)`\n\n```\n[also not a link](#99)\n```\n");
    const { status, out } = demoer("check");
    expect(out).toContain("demos/alpha/pages/intro.md: error: pages are named by their number");
    expect(out).toContain("demos/alpha/pages/4.md:3: error: #9 links to a page that does not exist; the guide has 4");
    expect(out).toContain("pages/4.md:3: error: #setup opens page 1");
    expect(out).toContain("pages/4.md:3: error: notes.txt: only images are given a built URL");
    expect(out).toContain("pages/4.md:3: error: missing.png: no such file in pages/");
    expect(out).toContain("pages/4.md:3: error: img/x.png: the build only includes images directly in pages/");
    expect(out).toContain(`pages/3.md:2: warning: the contents menu shows "install it"`);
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
    fs.rmSync(path.join(root, "public/_demoer/images/alpha/disk.img"));
    const later = new Date(Date.now() + 120_000);
    fs.utimesSync(path.join(root, "demos/beta/image/setup.sh"), later, later);
    const { status, out } = demoer("check");
    expect(out).toContain("public/_demoer/images/alpha/disk.img: error: not built: run demoer image alpha");
    expect(out).toContain("public/_demoer/images/beta/disk.img: warning: older than demos/beta/image/setup.sh");
    expect(out).toContain("Checked 2 demos: 1 error, 1 warning.");
    expect(status).toBe(1);
  });
});

test("build refuses a demo with errors", () => {
  makeDemo();
  write("demos/alpha/pages/1.md", "# One\n\n[Nowhere](#7)\n");
  const { status, out } = demoer("build", "alpha");
  expect(out).toContain("#7 links to a page that does not exist");
  expect(out).toContain("alpha has 1 error: fix them, or build anyway with --no-check.");
  expect(status).toBe(1);
});

describe("page", () => {
  test("add inserts a page and renumbers the links", () => {
    makeDemo();
    const { status, out } = demoer("page", "add", "alpha", "Setup", "--at", "2");
    expect(out).toContain("Created demos/alpha/pages/2.md.");
    expect(status).toBe(0);
    expect(read("demos/alpha/pages/1.md")).toBe("# One\n\nSee [the next page](#3).\n");
    expect(read("demos/alpha/pages/2.md")).toBe("# Setup\n\n");
    expect(read("demos/alpha/pages/3.md")).toBe("# Two\n\nBack to [the start](#1). ![Diagram](diagram.png)\n");
    expect(demoer("check").status).toBe(0);
  });

  test("add appends by default", () => {
    makeDemo();
    demoer("page", "add", "alpha", "Wrap-up");
    expect(read("demos/alpha/pages/3.md")).toBe("# Wrap-up\n\n");
  });

  test("move reorders the pages and their links", () => {
    makeDemo();
    write("demos/alpha/pages/3.md", "# Three\n\nSee [one](#1), [two](#2) and [three](#3). `[code](#1)`\n");
    expect(demoer("page", "move", "alpha", "3", "1").status).toBe(0);
    expect(read("demos/alpha/pages/1.md")).toBe("# Three\n\nSee [one](#2), [two](#3) and [three](#1). `[code](#1)`\n");
    expect(read("demos/alpha/pages/2.md")).toBe("# One\n\nSee [the next page](#3).\n");
    expect(read("demos/alpha/pages/3.md")).toBe("# Two\n\nBack to [the start](#2). ![Diagram](diagram.png)\n");
  });

  test("rejects a page number that is not one", () => {
    makeDemo();
    const { status, out } = demoer("page", "add", "alpha", "X", "--at", "zero");
    expect(out).toContain("Give a page number, 1 or more.");
    expect(status).toBe(1);
    expect(demoer("page", "move", "alpha", "1", "5").out).toContain("The new position must be from 1 to 2.");
  });
});

describe("new", () => {
  test("copies a demo, leaving out what git ignores, and sets the title", () => {
    makeDemo();
    write("demos/alpha/image/bin/big", "binary");
    write("demos/alpha/image/.gitignore", "bin/\n");
    spawnSync("git", ["init", "-q"], { cwd: root });
    const { status, out } = demoer("new", "my-demo", "--from", "alpha", "--title", 'Say "hi"');
    expect(out).toContain("Created demos/my-demo from demos/alpha.");
    expect(status).toBe(0);
    expect(JSON.parse(read("demos/my-demo/demo.json"))).toEqual({ ...CONFIG, title: 'Say "hi"' });
    expect(read("demos/my-demo/pages/1.md")).toBe(read("demos/alpha/pages/1.md"));
    expect(fs.existsSync(path.join(root, "demos/my-demo/image/setup.sh"))).toBe(true);
    expect(fs.existsSync(path.join(root, "demos/my-demo/image/bin/big"))).toBe(false);
  });

  test("refuses a name that exists or cannot be a subdomain", () => {
    makeDemo();
    expect(demoer("new", "alpha", "--from", "alpha").out).toContain("demos/alpha already exists.");
    expect(demoer("new", "My_Demo", "--from", "alpha").out).toContain("use lowercase letters, digits and hyphens");
  });
});

test("list shows each demo's title, pages and image", () => {
  makeDemo();
  makeDemo("beta");
  fs.rmSync(path.join(root, "public/_demoer/images/beta/disk.img"));
  expect(demoer("list").out).toBe("alpha  Alpha  2 pages  image built\nbeta   Alpha  2 pages  no image\n");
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
