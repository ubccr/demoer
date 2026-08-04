# Demoer

An interactive, web-based platform for hosting terminal-driven tutorials. Demoer presents step-by-step guides alongside a live terminal that runs in an isolated Docker container — no local setup required for learners.

## What It Does

- Presents structured tutorials with markdown instructions alongside a live terminal
- Spins up isolated, sandboxed Docker containers per tutorial session
- Streams real terminal I/O between the container and the browser in real time
- Supports any Docker image as the tutorial environment

## Design

For the technical design — architecture, request flow, the session lifecycle,
durable terminals, the reverse proxy, the data model, and the tutorial content
format — see **[DESIGN.md](DESIGN.md)**.

## Writing a tutorial

Teachers and admins write tutorials in the browser at `/authoring` — pages in a
markdown editor, settings in a form, images uploaded — and demoer stores them in
its database. Full guide: **[docs/WRITING-TUTORIALS.md](docs/WRITING-TUTORIALS.md)**.

Tutorials can also live on disk, which is how the shipped examples work. A
tutorial on disk runs as soon as it is there; run `demoer import-content` to copy
it into the database and unlock the browser editor.

A tutorial is a directory under `content/` (the slug is the directory name) with
three parts:

```
content/<slug>/
├── config.yml                # title, description, difficulty, tags, primary service
├── container/
│   ├── docker-compose.yml    # the service(s) that run the environment
│   └── Dockerfile            # optional, for a custom image
└── tutorial/
    ├── 1.md                  # numbered markdown pages, shown in order
    └── 2.md
```

`config.yml` holds the metadata:

```yaml
title: My Tutorial
description: A short description.
difficulty: beginner        # beginner | intermediate | advanced
tags: [shell, linux]
primary: shell              # the default terminal service (optional)
```

Each service in `container/docker-compose.yml` is a tutorial container. To expose a
service in the browser, publish its port with `ports: ["127.0.0.1::<port>"]`; the
backend maps it and reaches it through **host-based proxying** (HTTP and
WebSocket). Service labels (`demoer.shell`, `demoer.user`, `demoer.workdir`,
`demoer.exec`) control the terminal.

See [DESIGN.md](DESIGN.md#tutorial-content-format) for the full content format, and
[the reverse proxy](DESIGN.md#reverse-proxy) for the subdomain scheme and the
`PROXY_HOST_ENABLED` / `PROXY_HOST_DOMAIN` variables.

Editing a compose file in the browser is a separate capability that is **off by
default**; it needs `ALLOW_COMPOSE_EDITING=true`, because whoever writes a
compose file decides what runs on the host. Teachers and admins can edit one;
only an admin can save a file whose checks still report errors, and a tutorial
cannot be published while any error or warning is left.

> [!WARNING] **Read this before writing a compose file:**
> **[docs/SECURE-TUTORIALS.md](docs/SECURE-TUTORIALS.md)**.
> Learners get a root shell in the container and every tutorial shares one host,
> so the compose file is the security boundary — and at launch demoer starts
> whatever you write, without checking it. (The browser compose editor does lint
> as you type, but only at save time, only for known mistakes, and you can
> override it.) The guide covers resource limits, capability drops, networking,
> publishing ports safely, and has a hardened template plus a pre-flight
> checklist.

## Installation

Demoer ships as a self-contained binary — a Node.js [Single Executable
Application](https://nodejs.org/api/single-executable-applications.html) with the
runtime, backend, frontend, and database driver all embedded. There is **no
Node.js or npm to install** on the target host. Packages are published for Debian
(`.deb`), RHEL (`.rpm`), and as a Docker image.

> **Prerequisite:** Demoer launches tutorial environments as Docker containers, so
> the host must have a running [Docker](https://docs.docker.com/engine/install/)
> daemon. Downloads for `linux/amd64` and `linux/arm64` are on the
> [Releases](https://github.com/ubccr/demoer/releases) page.

### Debian / Ubuntu (`.deb`)

```sh
sudo apt install ./demoer_<version>_linux_amd64.deb
```

### RHEL / Fedora / Rocky (`.rpm`)

```sh
sudo dnf install ./demoer_<version>_linux_amd64.rpm
```

Both packages:

- install the binary to `/usr/bin/demoer` and a `systemd` unit `demoer.service`;
- create a system user `demoer` and add it to the `docker` group (so it can reach
  the Docker socket);
- create `/var/lib/demoer` for the SQLite database and tutorial content;
- write config to `/etc/demoer/demoer.env` and **generate a random
  `BETTER_AUTH_SECRET`** on first install;
- enable (but do not start) the service.

**Configure**, then **add tutorial content**, then **start**:

```sh
# 1. Review config — set the public URL to how users actually reach this host.
sudo vim /etc/demoer/demoer.env      # FRONTEND_URL / BETTER_AUTH_URL, port, etc.

# 2. Add tutorials (each is a directory with a config.yml — see "Writing a tutorial").
sudo cp -r my-tutorials/* /var/lib/demoer/content/
sudo chown -R demoer:demoer /var/lib/demoer/content

# 3. Start it.
sudo systemctl start demoer
sudo systemctl status demoer
journalctl -u demoer -f                 # follow logs
```

Pending database migrations run automatically on every start (via
`ExecStartPre=/usr/bin/demoer migrate`), so upgrades are just:

```sh
sudo apt install ./demoer_<newer>_linux_amd64.deb   # or dnf; config is preserved
sudo systemctl restart demoer
```

The **first account you register becomes the admin.**

### Docker

The image bundles the binary, frontend, and migrations. Because demoer drives the
Docker daemon to launch tutorial containers, mount the host's Docker socket
(Docker-out-of-Docker) and persist `/var/lib/demoer`:

```sh
docker run -d --name demoer \
  -p 3001:3001 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v demoer-data:/var/lib/demoer \
  -v /path/to/tutorials:/var/lib/demoer/content \
  -e BETTER_AUTH_SECRET="$(openssl rand -base64 32)" \
  -e FRONTEND_URL=http://localhost:3001 \
  -e BETTER_AUTH_URL=http://localhost:3001 \
  ghcr.io/ubccr/demoer:latest
```

The entrypoint applies migrations before starting the server. Configuration is via
the same environment variables documented in
[`packaging/demoer.env.example`](packaging/demoer.env.example).

### Uninstall

```sh
sudo apt remove demoer      # or: sudo dnf remove demoer
```

The `demoer` user and `/var/lib/demoer` (database + content) are **left in place**
so an accidental removal doesn't destroy data; remove them manually to fully purge.

### Building the packages (maintainers)

Releases are produced with [GoReleaser](https://goreleaser.com). The backend is
bundled and injected into per-arch SEAs by `scripts/build-sea.sh` (run
automatically from the GoReleaser `before` hook), then packaged into the
deb/rpm/image for `linux/amd64` and `linux/arm64`.

```sh
goreleaser release --clean            # tagged release (needs a git tag)
goreleaser release --snapshot --clean # local dry run, no publish
```

**Cross-compilation:** a Linux SEA is a `node` binary with a data blob injected by
`postject` (pure ELF manipulation — no execution), and the blob's only
arch-specific part is the embedded better-sqlite3 addon. `build-sea.sh` fetches
each target arch's `node` (matching version) and addon (matching ABI), so the deb
and rpm build for both arches on any Linux host. The Docker image's `RUN` steps do
execute in the target userland, so building the **non-native container image**
needs QEMU/binfmt (`docker run --privileged --rm tonistiigi/binfmt --install all`,
or `docker/setup-qemu-action` in CI); the deb/rpm/binary artifacts do not.

## Development Setup

### Prerequisites

- [Node.js](https://nodejs.org) >= 20
- [Docker](https://docs.docker.com/get-docker/) (Desktop or Engine)

### Install dependencies

```sh
npm install
```

### Set up the database & auth

The backend uses SQLite (Drizzle) and better-auth. Environment for both the
backend and frontend lives in a single `.env` at the repo root. From the root:

```sh
cp .env.example .env
# set BETTER_AUTH_SECRET in .env:
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
cd backend && pnpm db:migrate    # create/upgrade the SQLite schema
```

The **first account you register becomes the admin**; everyone else defaults to a
regular user. Admins/teachers create classes; students join with an invite code and
receive a temporary, class-scoped username for the duration of the class.

### Run in development

```sh
npm run dev
```

This starts the Vite dev server on `http://localhost:3000` (proxying API requests to the backend) and the Node.js backend on `http://localhost:3001`.

### Running from source (production mode)

In development the Vite dev server serves the frontend. To instead run the backend
the way it runs in production — serving the compiled SPA itself from
`frontend/dist` — **build the frontend first**. `frontend/dist` is a build artifact
and is not tracked in git, so a fresh checkout has no `dist/` until you build it;
without it the backend logs `Frontend dist not found` and serves API/WS only.

```sh
pnpm --dir frontend build          # produces frontend/dist, which the backend serves
```

Then start the backend as usual (it resolves `frontend/dist` relative to itself, or
set `FRONTEND_DIST=/path/to/dist` to point elsewhere). The packaged builds do this
automatically — `scripts/build-sea.sh` builds the frontend before packaging.

### Adding shadcn components

```sh
cd frontend
npx shadcn@latest add <component-name>
```

## License

MIT
