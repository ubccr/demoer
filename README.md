# Demoer

An interactive, web-based platform for hosting terminal-driven tutorials. Demoer presents step-by-step guides alongside a live terminal that runs in an isolated Docker container — no local setup required for learners.

## What It Does

- Presents structured tutorials with markdown instructions alongside a live terminal
- Spins up isolated, sandboxed Docker containers per tutorial session
- Streams real terminal I/O between the container and the browser in real time
- Supports any Docker image as the tutorial environment

## Architecture

```
┌─────────────────────────────────────────┐
│              Browser                    │
│  ┌─────────────────┐  ┌──────────────┐ │
│  │  Tutorial UI    │  │  xterm.js    │ │
│  │  (React/Shadcn) │  │  Terminal    │ │
│  └────────┬────────┘  └──────┬───────┘ │
└───────────┼──────────────────┼─────────┘
            │ HTTP/REST        │ WebSocket
            │ (via Vite proxy) │ (direct in dev)
┌───────────┼──────────────────┼─────────┐
│           ▼                  ▼         │
│  ┌─────────────────────────────────┐   │
│  │  Node.js Backend (:3001)       │   │
│  │  HTTP server + ws WebSocket    │   │
│  └──────────────┬──────────────────┘   │
│                 │ @docker/node-sdk     │
│  ┌──────────────▼──────────────────┐   │
│  │         Docker Engine           │   │
│  │  ┌──────────┐  ┌──────────┐    │   │
│  │  │Container │  │Container │... │   │
│  │  └──────────┘  └──────────┘    │   │
│  └─────────────────────────────────┘   │
└─────────────────────────────────────────┘
```

## Tech Stack

| Concern | Choice |
|---|---|
| Frontend framework | React 19 + TanStack Router |
| Component library | shadcn/ui (Base UI) + Tailwind CSS v4 |
| Build tool | Vite |
| In-browser terminal | xterm.js |
| Backend runtime | Node.js (via tsx) |
| HTTP server | Node.js `http` module |
| WebSocket | ws |
| Container sandboxing | Docker (via @docker/node-sdk) |
| Database | SQLite (better-sqlite3 + Drizzle ORM) |
| Authentication | better-auth (email/password + anonymous) |
| Tutorial content | Markdown with YAML frontmatter |

## Project Structure

```
demoer/
├── frontend/                # React + Vite SPA
│   └── src/
│       ├── components/      # Terminal.tsx, TutorialCard.tsx
│       │   └── ui/          # shadcn/ui components
│       ├── routes/          # TanStack Router file-based routes
│       │   ├── index.tsx    # Tutorial listing
│       │   └── tutorials/
│       │       └── $slug.tsx # Tutorial view + terminal
│       └── lib/             # api.ts, utils.ts
├── backend/                 # Node.js API server
│   ├── index.ts             # HTTP + WebSocket server
│   ├── docker.ts            # Container lifecycle
│   ├── sessions.ts          # Pending session store
│   ├── lib/
│   │   └── db.ts            # SQLite + Drizzle setup
│   └── db/
│       ├── schema.ts        # Drizzle schema
│       └── seed.ts          # Seed tutorials from content/
└── content/                 # Tutorial files
    └── hello-shell/
        ├── index.md         # Tutorial content + frontmatter
        └── Dockerfile       # Environment image (optional)
```

## Writing a Tutorial

Create a new directory under `content/` with an `index.md`:

```markdown
---
title: My Tutorial
description: A short description.
difficulty: beginner        # beginner | intermediate | advanced
tags: [shell, linux]
dockerImage: alpine:latest  # or a custom built image name
memoryMB: 128               # memory limit (default: 128)
cpuQuota: 50000             # CPU quota (default: 50000)
networkMode: none           # none | bridge (default: none)
shell: /bin/sh              # shell to exec (default: /bin/sh)
---

# My Tutorial

Your markdown content here...
```

Each tutorial runs inside its own Docker container built from the specified `dockerImage`. The container gets 128 MB of memory, 50% CPU, and no network access by default.

## Exposing container ports

When a tutorial's container publishes a port (e.g. `ports: ["0:80"]` in its `docker-compose.yml`), learners reach that service in the browser through **host-based proxying** — the only access mechanism (path-based proxying has been removed).

The backend proxies requests (HTTP **and** WebSocket) to the container based on the request's `Host` header, using the form:

```
<service>-<port>-<shortId>.<PROXY_HOST_DOMAIN>
```

where `<service>` is the compose service name, `<port>` is the container port, and `<shortId>` identifies the session.

Enable it with two env vars (see `backend/.env.example`):

| Variable | Purpose |
|---|---|
| `PROXY_HOST_ENABLED` | Set to `true` to enable host-based proxying. |
| `PROXY_HOST_DOMAIN` | Base domain for the subdomains (e.g. `example.com`). |

In production this requires **wildcard DNS** (`*.<domain>`) and a **wildcard TLS certificate** pointing at the backend; see `nginx.conf.template` for a reference reverse-proxy setup.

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

# 2. Add tutorials (each is a directory with an index.md — see "Writing a Tutorial").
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
