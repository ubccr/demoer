# Demoer

Demoer turns an application into a hands-on tutorial that runs entirely in the visitor's browser. The page shows your instructions beside a real Linux machine: terminals, and your app's web interface in a tab. The machine is [unkernel](https://github.com/pithings/unkernel), Linux compiled to WebAssembly, so there is no server to run: the built site is static files.

`demoer` is one program that creates, builds and serves demos; you don't need this repository, Bun or Node to use it. A project is a folder with a `demos/` folder in it, and each folder in `demos/` is one demo. Each demo builds to its own static site, so several can be served side by side (see [Hosting](#hosting)).

This repository is itself a project, with two example demos:

| Demo | Shows |
| --- | --- |
| [`nginx`](demos/nginx) | A web server. Small enough to read in a minute; `demoer add` starts a new demo from it by default. |
| [`grendel`](demos/grendel) | [Grendel](https://github.com/ubccr/grendel) provisioning a cluster of QEMU nodes, with Redfish and IPMI BMCs. Run `sh demos/grendel/image/build-bin.sh` once before its image; it needs Go, Docker and an arm64 C toolchain. |

## Make a demo

1. Download `demoer` for Linux or macOS (x64 or arm64) from the releases, and put it on your `PATH`. On macOS, the binary is not signed yet: clear the quarantine flag once with `xattr -d com.apple.quarantine demoer`.
2. In a new folder, `demoer add <name>` creates `demos/<name>` from the `nginx` template (`--from blank` for an empty machine), and adds `.demoer/` and `dist/` to `.gitignore`.
3. `demoer image <name>` builds the machine's disk, then `demoer serve <name>` serves it at http://localhost:5173/. The page updates as you edit the pages, and reloads when `demo.json` or the disk changes.
4. `demoer check <name>` finds mistakes in `demo.json` and the pages; `build` runs it too, and stops on errors.
5. `demoer build <name>` writes the site to `dist/<name>/`, ready to host.

Run commands anywhere inside the project; `demoer` finds it by looking for `demos/` in the current folder and the ones above.

## A demo's folder

```
demos/<name>/
  demo.json         title, memory, terminals and the app
  pages/1.md …      the instructions, one file per page
  image/setup.sh    builds the machine's disk
```

### `demo.json`

```json
{
  "title": "Nginx",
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
| `memoryMiB` | The machine's memory. The image build uses at least 1024. |
| `terminals` | One tab each, started when the machine boots. Without `command` a tab runs a login shell as `user`. `readOnly` ignores typing, and puts the tab in the panel below the others, where logs belong. |
| `app` | Optional. A tab showing the web server on `port` inside the machine, opened at `path`. The demo is ready once that path answers. |

### Pages

Pages are Markdown, numbered from `1.md`, with GitHub's syntax: tables, task lists, and alerts such as `> [!TIP]`. Each page's first `#` heading is its title in the guide's contents menu, and `[text](#3)` links to page 3. Code blocks get a copy button. Put images beside the pages and link them relatively, as in `![Diagram](diagram.png)`.

`demoer page add <name> "Title" --at 3` inserts a page 3, renumbering the files after it and every `#N` link to them, reference definitions included; `demoer page move <name> 5 2` moves page 5 to 2 the same way. The name can be left out when there is one demo.

### `image/setup.sh`

`demoer image <name>` boots unkernel's Debian 13 (arm64) machine with an empty disk, mounts the demo's `image/` folder read-only at `/mnt/src`, and runs `setup.sh` there as root. The network is on during the build, so `apt-get install` works. The disk it leaves behind is the demo's disk, kept in `.demoer/images/<name>/disk.img`. Output goes to plain pipes, not a terminal, so tools print no colors or progress bars, and a command that waits for input gets end of input instead of hanging. A failed build leaves the previous disk as it was, and with `--debug` it opens a root shell in the build machine at the point of failure. Lines that `setup.sh` prints starting with `==> ` mark its steps. In a terminal each step gets a spinner with its time and its last few lines of output, and the full output is printed only if the build fails; elsewhere, as in CI, every line is printed, with the elapsed time before each step.

Things to know when writing it:

- The machine boots with sysvinit. Start services from an `/etc/init.d` script enabled with `update-rc.d`.
- Packages try to start their services as they install. Write an `/usr/sbin/policy-rc.d` that exits 101 first, and remove it at the end, as the example does.
- The kernel has no IPv6. Remove `listen [::]` lines and similar from configuration.
- The visitor's user is `user`, with passwordless `sudo`.
- `demoer shell <name>` boots the built disk in your terminal, with changes thrown away on exit, for checking an image without a browser. `--mount` adds the `image/` folder at `/mnt/src`, to try `setup.sh` a line at a time, and `--forward 8080:80` opens the app at http://localhost:8080/.

## Commands

`demoer --help` lists the commands, and `demoer <command> --help` explains one. The demo's name can be left out when `demos/` holds a single demo.

| Command | Does |
| --- | --- |
| `add <name> [--from <template or demo>] [--title <text>]` | Creates `demos/<name>` from the `nginx` or `blank` template, or from a copy of one of the project's demos, leaving out files git ignores, such as built binaries. Starts a project in the current folder when there is none. |
| `check [name]` | Checks `demo.json`, that pages are numbered 1 to N, their `#N` links and images, and that the disk image is built from the current files in `image/`, compared by content with the `sources.json` that `image` writes beside the disk, so a fresh clone's new file times don't count as changes. Every demo when the name is left out. |
| `list` | Each demo with its title, page count and whether its disk image is built. |
| `page add [name] <title> [--at <n>]`, `page move [name] <from> <to>` | Insert or reorder pages, renumbering files and links. |
| `image <name> [--debug]` | Builds `.demoer/images/<name>/disk.img`. The read-only Debian system every demo shares is downloaded once into `~/.cache/unkernel`. |
| `shell <name> [--mount] [--forward <host:guest>]` | Boots the built disk in your terminal. |
| `serve <name> [--port <n>] [--host <address>]` | Serves the demo at http://localhost:5173/, updating open pages as you edit. |
| `build <name> [--no-check]` | Checks the demo, then writes the site to `dist/<name>/` in well under a second. |
| `preview <name> [--port <n>]` | Serves `dist/<name>/` at http://localhost:4173/. |

To serve two demos at once, give the second its own `--port`. Service workers only run on `localhost` or over HTTPS, so when `serve` runs on another machine, reach it through an SSH tunnel (`ssh -L 5173:localhost:5173 host`) rather than by its address, or the app tab cannot connect.

## Developing Demoer

The web app and the CLI live here, and need Bun 1.5 or later: run `bun install` once. In this repository, `bun run demoer <command>` runs the CLI from source, and `bun run <command>` is a shortcut for the common ones.

- `bun run build:app` builds the web app, with no demo in it, into `.demoer/app/`. `demoer build` and `serve` put a demo's config and pages into its page; run it again after changing `src/`.
- `bun run dev` serves the app with Vite's hot reload, with a demo from `demos/` served as `demoer serve` would; set `DEMO=<name>` when there are several.
- `bun run release` compiles `demoer` for Linux and macOS, x64 and arm64, into `.demoer/release/` with a `SHA256SUMS` file. Each binary carries Bun, the built app, the templates and the kernel, about 180 MB. `bun run release linux-arm64` builds just one. The `nginx` template is `demos/nginx`, and `blank` is `templates/blank`.
- `bun run test` builds the app, runs the CLI's tests, then runs the end-to-end tests in Chromium and WebKit against a built nginx demo, and in Chromium against `serve`. They need the nginx disk (`bun run image nginx`) and `bunx playwright install chromium webkit` once. `bun run typecheck` checks the TypeScript.

## Hosting

Each `dist/<name>/` is static and works from any web server that:

- answers HTTP Range requests, since the disk is read in pieces as the machine needs them;
- sends an ETag or Last-Modified that only changes when the file does;
- serves it over HTTPS, at the root of its own origin: the demo owns every path on it.

No COOP or COEP headers are needed. The build writes a gzipped copy beside each large asset, `unkernel-*.wasm.gz` for the 12 MiB kernel among them; serve those to browsers that accept gzip, as nginx's `gzip_static` does.

The disk image is a sparse 4 GiB file with a few hundred MiB of data. The build keeps its holes and its modification time, so a built demo is about the size of its data, and rebuilding leaves an unchanged image's ETag alone. Copy it with a tool that does too, and that keeps file times, such as `rsync -aS dist/ server:/srv/demos/`.

[`deploy/nginx.conf`](deploy/nginx.conf) serves each demo on its own subdomain, `<name>.demos.example.org` from `/srv/demos/<name>/`, with a wildcard certificate.

Visitors' changes to the machine are kept in their browser, tied to the image's URL, size and ETag. Deploying a new image clears them, so everyone starts from the new image. An ETag that changes on its own, as on servers behind a load balancer with different file times, clears them too.

## How it works

- The page boots the kernel in a Web Worker. The system and disk images are fetched in pieces with Range requests, and the disk's writes are kept in IndexedDB, so they survive a reload. **Reset** clears them.
- Terminals are processes spawned in the machine with a pseudo-terminal, drawn with xterm.js.
- The guide, terminals and app are tabs in a dock (react-resizable-panels' `Workspace`). Visitors drag tabs between panels or to an edge to split one, and the **Layout** menu swaps the sides, hides the bottom panel or resets the layout. The layout is saved in the browser. Moving the app tab reloads it in Safari, which lacks `moveBefore`.
- The app tab is an iframe on the same origin. A service worker (`public/sw.js`) passes every request outside `/_demoer/` to the demo page, which forwards it to the app's port inside the machine and returns the response. A small script injected into the app's HTML pages carries WebSockets the same way. **Open in new tab** works while the demo page stays open.
- If an outdated service worker is in charge, the page replaces it and reloads once. The app tab's **Reconnect** button does the same on demand.

## Browser support

The machine needs WebAssembly JSPI: Chrome or Edge 137, Firefox 153, or Safari 27 and later, on a desktop computer. Other browsers see a page saying so.

## Limits

- The machine has no network: anything the demo needs must be in the image.
- One CPU. More would need a cross-origin isolated page (COOP and COEP headers).
- The machine is emulated arm64 and slower than a native one. Interpreters like Python and Node start slowly.
- The app tab reaches one port.
