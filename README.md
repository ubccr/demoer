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

### Adding shadcn components

```sh
cd frontend
npx shadcn@latest add <component-name>
```

## License

MIT
