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

Demoer ships as a container image, `ghcr.io/ubccr/demoer`, for `linux/amd64` and
`linux/arm64`. The [`deploy/`](deploy) directory holds a ready-to-use Compose
setup with [Traefik](https://traefik.io) in front for TLS.

**You need:**

- a Linux host with [Docker Engine](https://docs.docker.com/engine/install/) and
  the Compose plugin;
- a DNS name that points at the host, with ports 80 and 443 reachable (Traefik
  gets the certificate from Let's Encrypt on its own).

> [!WARNING]
> Demoer launches tutorials on the host's Docker daemon through the mounted
> Docker socket. Access to that socket is root on the host. Run demoer on a
> machine that is dedicated to it.

### Set up

```sh
# 1. Get the deployment files.
git clone https://github.com/ubccr/demoer.git
cd demoer/deploy

# 2. Configure. Set DEMOER_VERSION, DOMAIN, ACME_EMAIL and BETTER_AUTH_SECRET.
cp .env.example .env
vim .env

# 3. Create the tutorial directory. It must be this exact path — see below.
sudo mkdir -p /var/lib/demoer/content
sudo cp -r my-tutorials/* /var/lib/demoer/content/     # optional

# 4. Start.
docker compose up -d
docker compose logs -f demoer
```

On its first start demoer creates the admin account, `admin@demoer.local`, and
prints a one-time link in the log. Open the link, choose a password, then sign in
with that address:

```
the admin account admin@demoer.local has no password yet — set one at https://<DOMAIN>/set-password#token=…
```

The link works once and lasts 24 hours. Until a password is set, every restart
prints a new one. Nobody becomes an admin by registering: accounts created on the
sign-in page are regular users and wait for an admin to approve them. To use a
different address for the admin, set `ADMIN_EMAIL` in `.env` before the first
start.

How the pieces fit:

- Both containers use host networking. Demoer listens on `127.0.0.1:3001` only;
  Traefik listens on 80 and 443 and is the one way in.
- Tutorial content is mounted at `/var/lib/demoer/content` **on both sides**.
  The path must be the same on the host and in the container, because a
  tutorial's relative bind mounts are resolved inside the container but opened
  by the Docker daemon on the host. To keep content elsewhere, change both sides
  of the mount and set `CONTENT_DIR` to match.
- The database lives in the `demoer-data` volume.
- Traefik's routes are in `deploy/traefik-dynamic.yml`. Traefik is not given the
  Docker socket and does not read container labels.

### Tutorial ports in the browser (wildcard subdomains)

A tutorial can show a web service at `<service>-<port>-<id>.<DOMAIN>`. This needs
a wildcard certificate, which Let's Encrypt only issues through a DNS challenge:

1. Point wildcard DNS (`*.<DOMAIN>`) at the host.
2. In `deploy/compose.yaml`, swap the `tlschallenge` line for the `dnschallenge`
   line, name your [DNS provider](https://doc.traefik.io/traefik/https/acme/#providers),
   and pass its credentials to the `traefik` service.
3. In `deploy/traefik-dynamic.yml`, uncomment the `demoer-proxy` router.
4. Set `PROXY_HOST_ENABLED=true` in `.env`, then `docker compose up -d`.

### Upgrade

```sh
cd demoer/deploy
vim .env                       # raise DEMOER_VERSION
docker compose pull
docker compose up -d
```

Pending database migrations run when the container starts. Running tutorials
keep running across the upgrade — they are separate containers — and are picked
up again when demoer comes back. Open terminals are disconnected.

Migrations are not reversible. [Back up](#back-up) first if you may need to go
back to the older version.

### Back up

Everything demoer owns is the database volume and the content directory:

```sh
docker compose stop demoer
docker run --rm -v demoer_demoer-data:/data -v "$PWD":/backup debian:bookworm-slim \
  tar czf /backup/demoer-data-$(date +%F).tar.gz -C /data .
docker compose start demoer
sudo tar czf demoer-content-$(date +%F).tar.gz -C /var/lib/demoer content
```

### Admin commands

```sh
docker compose exec demoer demoer import-content   # copy on-disk tutorials into the database
docker compose exec demoer demoer migrate          # apply migrations by hand
docker compose exec demoer demoer create-admin <email>   # add an admin, or promote an account
docker compose exec demoer demoer reset-link <email>     # one-time link to set a new password
```

Demoer sends no email, so `reset-link` is how a forgotten password is recovered:
run it and pass the link on. Setting a new password signs the account out
everywhere.

### Many sessions at once

Each running tutorial gets its own Docker network, and Docker's default address
pools allow about 30 of them. For a class, give the daemon more room in
`/etc/docker/daemon.json` and restart Docker:

```json
{
  "default-address-pools": [{ "base": "10.200.0.0/16", "size": 24 }]
}
```

### Moving from a `.deb` / `.rpm` install

Earlier releases shipped as packages with a systemd service. To move:

```sh
sudo systemctl disable --now demoer
cd demoer/deploy && docker compose up --no-start       # creates the volume
docker run --rm -v demoer_demoer-data:/data -v /var/lib/demoer:/old debian:bookworm-slim \
  sh -c 'cp /old/demoer.db* /data/'
docker compose up -d
```

Tutorial content already sits at `/var/lib/demoer/content` and is used as is.
Carry your settings over from `/etc/demoer/demoer.env` to `deploy/.env`
(keep the same `BETTER_AUTH_SECRET`), then remove the package.

### Building the image (maintainers)

```sh
docker build -t demoer .
```

Pushing a `v*` tag runs `.github/workflows/release.yml`, which builds the image
for both architectures and publishes it to `ghcr.io`.

## Development Setup

### Prerequisites

- [pnpm](https://pnpm.io/installation) 12. pnpm downloads the Node.js release
  each package pins in its `package.json`, so you do not install Node.js
  yourself.
- [Docker](https://docs.docker.com/get-docker/) (Desktop or Engine)

### Install dependencies

The backend and the frontend are separate packages:

```sh
pnpm --dir backend install
pnpm --dir frontend install
```

### Set up the database & auth

The backend uses SQLite (Drizzle) and better-auth. Environment for both the
backend and frontend lives in a single `.env` at the repo root. From the root:

```sh
cp .env.example .env
# set BETTER_AUTH_SECRET in .env:
openssl rand -base64 32
cd backend && pnpm db:migrate    # create/upgrade the SQLite schema
```

The backend creates the admin account, `admin@demoer.local`, on its first start
and logs a one-time link for setting its password. Accounts registered on the sign-in
page are regular users that an admin approves. Admins/teachers create classes; students join with an invite code and
receive a temporary, class-scoped username for the duration of the class.

### Run in development

In two terminals:

```sh
pnpm --dir backend dev      # the API, on BACKEND_PORT from .env
pnpm --dir frontend dev     # the Vite dev server, on VITE_PORT from .env
```

The Vite dev server proxies API requests to the backend at `VITE_BACKEND_HOST`.

### Running from source (production mode)

In development the Vite dev server serves the frontend. To instead run the backend
the way it runs in production — serving the compiled SPA itself from
`frontend/dist` — **build the frontend first**. `frontend/dist` is a build artifact
and is not tracked in git, so a fresh checkout has no `dist/` until you build it;
without it the backend logs `Frontend dist not found` and serves API/WS only.

```sh
pnpm --dir frontend build          # produces frontend/dist, which the backend serves
pnpm --dir backend build           # bundles the backend into backend/dist/index.js
cd backend && pnpm exec node --env-file=../.env dist/index.js
```

The backend resolves `frontend/dist` relative to itself; set
`FRONTEND_DIST=/path/to/dist` to point elsewhere. The image build
(`docker build -t demoer .`) does all of this for you.

### Tests

```sh
pnpm --dir backend test       # store, routes and helpers, on an in-memory database
pnpm --dir frontend test      # components and hooks
pnpm --dir backend test:e2e   # the real server against Docker; about five minutes
```

The end-to-end suite starts the server on a temporary database and launches the
tutorials in `backend/e2e/fixtures`. It covers terminals, the reverse proxy,
restarts and the idle sweep.

> [!WARNING]
> Do not run `test:e2e` on a host with real demoer sessions. On start, the server
> removes every `demoer-<uuid>` compose project it has no record of, and the
> server under test has none. The suite checks for such projects and refuses to
> start when it finds any.

### Adding shadcn components

```sh
cd frontend
npx shadcn@latest add <component-name>
```

## License

MIT
