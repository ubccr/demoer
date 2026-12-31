<h1 align="center">Demoer</h1>

<p align="center">
  <b>Turn your application into a hands-on tutorial that runs entirely in the visitor's browser.</b><br>
  Your instructions sit beside a real Linux machine, with terminals and your app's web interface in a tab, all served as static files.
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#writing-a-demo">Writing a demo</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#hosting">Hosting</a> ·
  <a href="#how-it-works">How it works</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/site-dark.gif">
    <img src="docs/site-light.gif" alt="A Demoer page: a Run button in the guide runs curl against nginx in the shell, then the Site tab shows the page change after a sed edit" width="900">
  </picture>
</p>

## Why Demoer?

- **No server to run.** The machine is [unkernel](https://github.com/pithings/unkernel), Linux compiled to WebAssembly. A built demo is a folder of static files you can put on any web host.
- **A real machine, not a recording.** Visitors get Debian 13 with working terminals, and your app's web interface in a tab, WebSockets included. Whatever they change stays in their browser until they press **Reset**.
- **Guides in Markdown.** Pages use GitHub's syntax, including tables, task lists, `> [!TIP]` alerts and inline HTML. Code blocks are highlighted and get a copy button, shell commands get a **Run** button that types them into the terminal, and the page updates while you write.
- **One binary.** `demoer` creates, checks, builds and serves demos. You don't need this repository, Bun or Node.

## Install

On Linux (glibc, x64 or arm64) or a Mac with Apple Silicon:

```sh
curl -fsSL https://raw.githubusercontent.com/ubccr/demoer/main/install.sh | sh
```

[`install.sh`](install.sh) downloads the latest [release](https://github.com/ubccr/demoer/releases), checks it against the release's `SHA256SUMS`, and puts it in `~/.local/bin`, without `sudo`. Run it again to upgrade; `demoer --version` prints the version you have. To choose the version or the folder, set `DEMOER_VERSION` or `DEMOER_INSTALL_DIR`:

```sh
curl -fsSL https://raw.githubusercontent.com/ubccr/demoer/main/install.sh | DEMOER_VERSION=2.0.0 DEMOER_INSTALL_DIR=~/bin sh
```

## Quick start

```sh
mkdir my-demos && cd my-demos
demoer add hello      # create demos/hello from the nginx template
demoer image hello    # build the machine's disk (about 20 seconds)
demoer shell hello    # optional: boot the disk in your terminal to check it
demoer serve hello    # open http://localhost:5173/; it updates as you edit
demoer build hello    # write the static site to dist/hello/
```

<p align="center">
  <img src="docs/cli.gif" alt="A terminal running demoer add, demoer image showing the last lines of setup.sh as it runs, demoer shell running curl and service nginx status inside the machine, then demoer serve" width="900">
</p>

A project is any folder with a `demos/` folder in it, and each folder in `demos/` is one demo that builds to its own site. `demoer` finds the project from anywhere inside it, and the demo's name can be left out when there is only one. `demoer add` also adds `.demoer/` and `dist/` to `.gitignore`.

### Examples

This repository is itself a project, with three demos:

| Demo | Shows |
| --- | --- |
| [`nginx`](demos/nginx) | A web server. It is short enough to read in a minute, and it is the template `demoer add` starts from. |
| [`prometheus`](demos/prometheus) | Prometheus, node_exporter and Alertmanager: PromQL queries, graphs of the machine under load, recording rules, and alerts that fire into a notifications panel. |
| [`slurm`](demos/slurm) | A four-node Slurm cluster with accounting in MariaDB: batch jobs, arrays and dependencies, limits, and draining and losing nodes. |

## Writing a demo

```
demos/<name>/
├── demo.json         title, memory, terminals and the app
├── pages/
│   ├── 1.md          the instructions, one file per page
│   └── 2.md
└── image/
    └── setup.sh      builds the machine's disk
```

### `demo.json`

```json
{
  "$schema": "https://raw.githubusercontent.com/ubccr/demoer/main/schema/demo.schema.json",
  "title": "Nginx",
  "description": "Serve a page with nginx, edit it, and watch the requests arrive in the access log.",
  "memoryMiB": 1024,
  "terminals": [
    { "title": "Shell" },
    { "title": "Access log", "command": ["tail", "-n", "50", "-F", "/var/log/nginx/access.log"], "readOnly": true }
  ],
  "app": { "title": "Site", "port": 80, "path": "/" }
}
```

| Field | Meaning |
| --- | --- |
| `title` | Shown in the header and the browser tab. |
| `description` | Optional. One line shown under the title on the [index page](#hosting-several-demos). `demoer add` leaves it out of the copy. |
| `memoryMiB` | The machine's memory. The image build uses at least 1024. |
| `terminals` | Each one is a tab, started when the machine boots. Without `command`, a tab runs a login shell as `user`. `readOnly` ignores typing and moves the tab to the bottom panel, where logs belong. |
| `app` | Optional. A tab showing the web server on `port` inside the machine, opened at `path`. The demo counts as ready once that path answers. |

The `$schema` line, which `demoer add` writes, lets editors such as VS Code complete and check the file against [`schema/demo.schema.json`](schema/demo.schema.json).

### Pages

Pages are Markdown files numbered from `1.md`. Each page's first `#` heading is its title in the guide's contents menu, and `[text](#3)` links to page 3. Put images beside the pages and link them relatively, as in `![Diagram](diagram.png)`.

Code blocks tagged `bash`, `sh`, `shell` or `zsh` get a **Run** button, which types the block into the terminal the visitor used last, or the first one. Write `norun` after the language (` ```bash norun `) for a block that shouldn't be run, and tag output `console` or `text`.

### `image/setup.sh`

`demoer image` boots unkernel's Debian 13 (arm64) machine with an empty disk, mounts the demo's `image/` folder read-only at `/mnt/src`, and runs `setup.sh` there as root. The network is on during the build, so `apt-get install` works. The resulting disk is kept in `.demoer/images/<name>/disk.img`.

In a terminal, `demoer image` shows the last few lines of `setup.sh`'s output while it runs, and the full output only if the build fails. Elsewhere, as in CI, every line is printed as it comes. A failed build leaves the previous disk unchanged, and `--debug` opens a root shell in the build machine at the point of failure.

`demoer image --all` skips each demo whose `image/` files are the ones its disk was built from, since a rebuilt disk clears visitors' changes. It goes on after a failed build, and lists the failures at the end. It can't tell when newer Debian packages are available: name a demo to rebuild its image regardless.

Things to know when writing it:

- The machine boots with sysvinit. Start services from an `/etc/init.d` script enabled with `update-rc.d`.
- Packages try to start their services as they install. Write an `/usr/sbin/policy-rc.d` that exits 101 first, and remove it at the end, as the nginx example does.
- Output goes to plain pipes, not a terminal, so tools print no colors or progress bars, and a command that waits for input gets end of input instead of hanging.
- The kernel has no IPv6. Remove `listen [::]` lines and similar settings from configuration.
- The visitor's user is `user`, with passwordless `sudo`.

To check an image without a browser, `demoer shell <name>` boots it in your terminal with a login shell as `user`, as visitors get, and throws changes away on exit (press Ctrl-] to quit at once). `--mount` adds the `image/` folder at `/mnt/src`, so you can try `setup.sh` a line at a time.

## Commands

`demoer --help` lists the commands, and `demoer <command> --help` explains one.

| Command | What it does |
| --- | --- |
| `add <name> [--from <template or demo>] [--title <text>]` | Creates `demos/<name>` from the `nginx` or `blank` template, or from a copy of one of the project's demos, leaving out files git ignores, such as built binaries. Starts a project in the current folder when there is none. |
| `check [name]` | Checks `demo.json`, that pages are numbered 1 to N, their `#N` links and images, and that the disk image was built from the current `image/` files. Files are compared by content, so a fresh clone's new file times don't count as changes. Checks every demo, and `demos/index.md`, when the name is left out. |
| `ls [--json]` | Lists each demo with its title, page count, app and disk image: when it was built and its size, or what to run when it is missing or out of date. `list` works too, and `--json` prints the same for scripts. |
| `image <name> [--debug]`<br>`image --all` | Builds `.demoer/images/<name>/disk.img`. `--all` builds the images that are missing or out of date, one after another. The read-only Debian system every demo shares is downloaded once into `~/.cache/unkernel`. |
| `shell <name> [--mount]` | Boots the built disk in your terminal. |
| `serve <name> [--port <n>] [--host <address>]` | Serves the demo at http://localhost:5173/, updating open pages as you edit them. |
| `build <name> [--out <dir>] [--no-check]`<br>`build --all [--url <template>] [--out <dir>] [--no-check]` | Checks the demo, then writes the site to `dist/<name>/`. That takes well under a second, plus a few seconds to compress the disk the first time and after each `demoer image`. `--all` builds every demo, then writes `dist/index.html`, a page linking to each of them (see [Hosting several demos](#hosting-several-demos)). `--out` builds into another folder instead of `dist/` (see [Hosting](#hosting)). |
| `preview <name> [--port <n>]`<br>`preview --all` | Serves `dist/<name>/` at http://localhost:4173/. `--all` serves the index page there, and each demo at `http://<name>.localhost:4173/`. |
| `licenses` | Prints the licenses of Demoer and the software in it. |

To serve two demos at once, give the second its own `--port`.

> [!IMPORTANT]
> Service workers only run on `localhost` or over HTTPS. When `serve` runs on another machine, reach it through an SSH tunnel (`ssh -L 5173:localhost:5173 host`) rather than by the machine's address, or the app tab cannot connect.

## Hosting

Each `dist/<name>/` folder is static and works on any web server that:

- answers HTTP Range requests, since the disk is read in pieces as the machine needs them;
- sends an ETag or Last-Modified header that only changes when the file does;
- serves it over HTTPS, at the root of its own origin, because the demo owns every path on it.

No COOP or COEP headers are needed. The build writes a gzipped copy beside each large asset, including `unkernel-*.wasm.gz` for the 12 MiB kernel. Serve those to browsers that accept gzip, as nginx's `gzip_static` and Caddy's `precompressed` do.

The disk image is a sparse 4 GiB file holding a few hundred MiB of data. The build hard-links it into `dist/`, so a built demo is about the size of its data, and rebuilding an unchanged image leaves its ETag alone. When `dist/` is on another file system, the build copies the image instead, without its holes and only when it changed. Beside it goes `disk.<version>.pack`, the same disk compressed, which visitors download instead: less than half the data. Copy both with a tool that keeps holes and file times:

```sh
rsync -aS dist/ server:/srv/demos/
```

The version in the pack's name is the image's modification time, followed by the number of the pack's format. Visitors' browsers compare the time with the `Last-Modified` header of `disk.img`. If the header is missing or the copy changed the file times, demos still work, but visitors download the uncompressed disk, and the browser's console says so. Browsers can cache `.pack` files permanently, since a new disk gets a new name. For the same reason, `rsync` leaves the packs of earlier disks on the server; add `--delete` to remove them, along with anything else in `/srv/demos/` that is not in `dist/`.

On the server itself, build straight into the folder it serves, and rebuild only the disks that need it:

```sh
demoer image --all
demoer build --all --out /srv/demos
```

Each demo's old site is served until its new one is complete. The build replaces only sites that demoer built, and leaves everything else in the folder, including demos you have since removed from the project. Give your user the folder (`sudo chown "$USER" /srv/demos`) rather than building with `sudo`.

[`deploy/nginx.conf`](deploy/nginx.conf), for nginx, and [`deploy/Caddyfile`](deploy/Caddyfile), for Caddy, serve each demo on its own subdomain, `<name>.demos.example.org`, from `/srv/demos/<name>/`, with a wildcard certificate.

Visitors' changes to the machine are kept in their browser and tied to the image's URL, size and ETag. Deploying a new image clears them, so everyone starts from the new image. An ETag that changes on its own clears them too, as happens behind a load balancer whose servers have different file times.

### Hosting several demos

`demoer build --all` builds every demo and writes `dist/index.html`, a page listing each demo's title and description with a link to it. Copy all of `dist/` to the server, and serve `index.html` on the bare domain, as the example nginx and Caddy configs do for `demos.example.org`.

By default the page links each demo to `<name>.` followed by its own host, so the index at `demos.example.org` links to `nginx.demos.example.org`. For another layout, give the links' pattern with `{name}` in the host, since each demo needs an origin of its own:

```sh
demoer build --url 'https://{name}-demo.example.org/'
```

The Demoer name in each demo's header links back to the index page. Demos built with `--url` have no such link, since their hosts don't tell where the index is, and neither does a demo built alone: update one demo of several with `--all` too, or it loses its link.

An optional `demos/index.md` is shown above the list, and its `#` heading also names the browser tab. The build copies nothing beside the page, so links and images in it need full URLs. Without the file, the page is headed "Demos".

`demoer preview --all` serves the index at http://localhost:4173/ and each demo at `http://<name>.localhost:4173/`, which browsers resolve to your own computer without setup.

## How it works

- The page boots the kernel in a Web Worker. The system and disk images are fetched in pieces with Range requests. The service worker (`src/sw/packed.ts`) answers the disk's requests from its pack, which holds each 256 KiB of the disk gzipped, and from `disk.img` when the pack is missing or can't be read. `demoer serve` has no pack and always uses `disk.img`. The disk's writes are kept in IndexedDB, so they survive a reload, and **Reset** clears them.
- Terminals are processes spawned in the machine with a pseudo-terminal, drawn with xterm.js.
- The guide, terminals and app are tabs in a dock built on react-resizable-panels' `Workspace`. Visitors can drag tabs between panels, or to an edge to split one. The **Layout** menu swaps the sides, hides the bottom panel or resets the layout, and the layout is saved in the browser. In a window narrower than 768 pixels, such as on a phone, the guide is above one panel with all the other tabs, and only the split between them can be changed. That layout is saved separately. Moving the app tab reloads it in Safari, which lacks `moveBefore`.
- The app tab is a same-origin iframe. A service worker (`src/sw/sw.ts`) passes every request outside `/_demoer/` to the demo page, which forwards it to the app's port inside the machine and streams the response back, so server-sent events and long downloads work. Requests keep their headers, with `Origin` and `Referer` rewritten to the app's own address so CSRF checks pass, and redirects to that address stay on the demo's origin. Cookies are kept in the browser's cookie jar, so the app's scripts see them in `document.cookie`. A small script injected into the app's HTML pages carries WebSockets the same way. **Open in new tab** works as long as the demo page stays open. A demo without an app registers the worker as `/sw.js?no-app`, and it then serves only the disk.
- If an outdated service worker is in charge, the page replaces it and reloads once. The app tab's **Reconnect** button does the same on demand.

### Browser support

The machine needs WebAssembly JSPI, which means Chrome or Edge 137, Firefox 153, or Safari 27 or later, on a desktop computer. Other browsers see a page explaining this.

### Limits

- The machine has no network, so everything the demo needs must be in the image.
- It has one CPU. More would need a cross-origin isolated page (COOP and COEP headers).
- The machine is emulated arm64 and slower than a native one. Interpreters like Python and Node start slowly.
- The app tab reaches one port.
- The app's cookies are ordinary cookies on the demo's origin, so `HttpOnly` doesn't hide them from scripts. Cookies for a path narrower than `/` are kept only while the demo page stays open.

## Developing Demoer

The web app and the CLI live in this repository and need Bun 1.5 or later. Run `bun install` once. Here, `bun run demoer <command>` runs the CLI from source, and `bun run <command>` is a shortcut for the common commands.

| Command | What it does |
| --- | --- |
| `bun run build:app` | Builds the web app, with no demo in it, into `.demoer/app/`. `demoer build` and `serve` put a demo's config and pages into it. Run it again after changing `src/`. |
| `bun run dev` | Serves the app with Vite's hot reload, with a demo from `demos/` served as `demoer serve` would. Set `DEMO=<name>` when there are several demos. |
| `bun run test` | Builds the app, runs the unit and CLI tests, then runs the end-to-end tests in Chromium and WebKit against a built nginx demo, and in Chromium against `serve`. They need the nginx disk (`bun run image nginx`) and, once, `bunx playwright install chromium webkit`. |
| `bun run typecheck` | Checks the TypeScript, including the service worker's. |
| `bun run format` | Formats the code and sorts its imports with [Biome](https://biomejs.dev/). The tests in CI fail on a file that is not formatted. |
| `bun run schema` | Regenerates `schema/demo.schema.json` from `src/lib/demo-schema.ts`; a test fails when it is out of date. |
| `bun run release [target]` | Compiles `demoer` for Linux (x64 and arm64) and macOS (arm64) into `.demoer/release/` with a `SHA256SUMS` file. Each binary carries Bun, the built app, the templates and the kernel, about 160 MB. Pass a target such as `linux-arm64` to build just one. |

The `nginx` template is `demos/nginx`, and `blank` is `templates/blank`.

To release, push a version tag such as `v2.0.0`. CI builds the binaries, which take their `--version` from the tag, into a draft release, and `install.sh` sees them once you publish it. Run from source, `demoer --version` prints `dev`.

## License

Demoer is free software under the [GNU General Public License](LICENSE), version 3 or later. The guides, disk images and apps you make with it are yours, under whatever terms you choose. The `nginx` and `blank` templates, which `demoer add` copies into your project, are under [MIT-0](templates/LICENSE), so you can use them without credit.

A demo's machine is [unkernel](https://github.com/pithings/unkernel), a separate program that contains the Linux kernel and BusyBox under version 2 of the GPL. Every site `demoer build` writes includes `/_demoer/licenses.txt`, with the licenses of the software in it and where to get the source. Keep that file when you publish a site. `demoer licenses` prints the same text. Your disk image also holds the Debian packages and other software you install, whose licenses apply when you publish it.
