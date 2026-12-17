# Demoer

Demoer turns an application into a hands-on tutorial that runs entirely in the visitor's browser. The page shows your instructions beside a real Linux machine: terminals, and your app's web interface in a tab. The machine is [unkernel](https://github.com/pithings/unkernel), Linux compiled to WebAssembly, so there is no server to run: the built site is static files.

One copy of this repository makes one demo. To host several, build each one and serve them side by side (see [Hosting](#hosting)).

## Make a demo

1. Create a repository from this template, or copy it.
2. `pnpm install` (Node 24 or later).
3. Edit `demo/`, the only folder a demo normally changes.
4. `pnpm run image` to build the machine's disk, then `pnpm run dev` and open http://localhost:5173/.

The example in `demo/` serves a page with nginx. It is small enough to read in a minute and shows each part.

## The demo folder

```
demo/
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
| `terminals` | One tab each, started when the machine boots. Without `command` a tab runs a login shell as `user`. `readOnly` ignores typing. |
| `app` | Optional. A tab showing the web server on `port` inside the machine, opened at `path`. The demo is ready once that path answers. |

### Pages

Pages are Markdown, numbered from `1.md`, with GitHub's syntax: tables, task lists, and alerts such as `> [!TIP]`. Code blocks get a copy button. Put images beside the pages and link them relatively, as in `![Diagram](diagram.png)`.

### `image/setup.sh`

`pnpm run image` boots unkernel's Debian 13 (arm64) machine under Node with an empty disk, mounts `demo/image` read-only at `/mnt/src`, and runs `setup.sh` there as root. The network is on during the build, so `apt-get install` works. The disk it leaves behind is the demo's disk.

Things to know when writing it:

- The machine boots with sysvinit. Start services from an `/etc/init.d` script enabled with `update-rc.d`.
- Packages try to start their services as they install. Write an `/usr/sbin/policy-rc.d` that exits 101 first, and remove it at the end, as the example does.
- The kernel has no IPv6. Remove `listen [::]` lines and similar from configuration.
- The visitor's user is `user`, with passwordless `sudo`.
- `pnpm run shell` boots the built disk in your terminal, with changes thrown away on exit, for checking an image without a browser.

## Commands

| Command | Does |
| --- | --- |
| `pnpm run image` | Builds `public/_demoer/images/disk.img`, and copies `debian.erofs`, the read-only system, beside it. unkernel downloads that once into `~/.cache/unkernel`. |
| `pnpm run dev` | Serves the demo at http://localhost:5173/ with live reload of pages and code. |
| `pnpm run build` | Writes the site to `dist/`. |
| `pnpm run preview` | Serves `dist/` at http://localhost:4173/. |
| `pnpm run test` | Builds, then runs the end-to-end tests in Chromium and WebKit. Needs `pnpm exec playwright install chromium webkit` once. |
| `pnpm run shell` | Boots the built disk in your terminal. |

Service workers only run on `localhost` or over HTTPS. When the dev server runs on another machine, reach it through an SSH tunnel (`ssh -L 5173:localhost:5173 host`) rather than by its address, or the app tab cannot connect.

## Hosting

`dist/` is static and works from any web server that:

- answers HTTP Range requests, since the disk is read in pieces as the machine needs them;
- sends an ETag or Last-Modified that only changes when the file does;
- serves it over HTTPS, at the root of its own origin: the demo owns every path on it.

No COOP or COEP headers are needed.

The disk image is a sparse 4 GiB file with a few hundred MiB of data. The build keeps its holes, so `dist/` is about the size of the data. Copy it with a tool that does too, and that keeps file times, such as `rsync -aS dist/ server:/srv/demos/nginx/`.

[`deploy/nginx.conf`](deploy/nginx.conf) serves one demo per subdomain from `/srv/demos/<name>/`, with a wildcard certificate.

Visitors' changes to the machine are kept in their browser, tied to the image's URL, size and ETag. Deploying a new image clears them, so everyone starts from the new image. An ETag that changes on its own, as on servers behind a load balancer with different file times, clears them too.

## How it works

- The page boots the kernel in a Web Worker. The system and disk images are fetched in pieces with Range requests, and the disk's writes are kept in IndexedDB, so they survive a reload. **Reset** clears them.
- Terminals are processes spawned in the machine with a pseudo-terminal, drawn with xterm.js.
- The app tab is an iframe on the same origin. A service worker (`public/sw.js`) passes every request outside `/_demoer/` to the demo page, which forwards it to the app's port inside the machine and returns the response. A small script injected into the app's HTML pages carries WebSockets the same way. **Open in new tab** works while the demo page stays open.
- If an outdated service worker is in charge, the page replaces it and reloads once. The app tab's **Reconnect** button does the same on demand.

## Browser support

The machine needs WebAssembly JSPI: Chrome or Edge 137, Firefox 153, or Safari 27 and later, on a desktop computer. Other browsers see a page saying so.

## Limits

- The machine has no network: anything the demo needs must be in the image.
- One CPU. More would need a cross-origin isolated page (COOP and COEP headers).
- The machine is emulated arm64 and slower than a native one. Interpreters like Python and Node start slowly.
- The app tab reaches one port.
