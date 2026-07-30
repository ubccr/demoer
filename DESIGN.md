# Demoer Design

This document tells you how Demoer works. It describes the parts of the system,
the data, and the flow of each request.

> This document uses ASD-STE100 Simplified Technical English. Sentences are short.
> Each sentence gives one idea. The text uses the active voice and the present
> tense. Each term has one meaning.

## Terminology

| Term | Meaning |
|---|---|
| The backend | The Node.js server process. |
| The frontend | The web application in the browser. |
| A session | One live tutorial instance for one user. A session is a set of containers. |
| A tutorial container | One Docker container in a session. |
| A terminal | One shell process in a tutorial container. The backend owns the terminal. |
| The reverse proxy | The part of the backend that sends browser requests to a container. |
| The database | The SQLite database. |
| A compose project | The Docker Compose project for one session. Its name is `demoer-<sessionId>`. |

## What the system does

Demoer shows a step-by-step tutorial next to a live terminal. The terminal runs
in an isolated Docker container. The learner does not install software on the
local machine.

The system does these tasks:

- It shows tutorial text and a live terminal together.
- It starts one isolated container set for each session.
- It sends terminal data between the container and the browser in real time.
- It sends web traffic to a container port through the reverse proxy.

## System overview

The system has three parts: the frontend, the backend, and the Docker Engine. The
backend is the center of the system. It speaks to the browser, to the database,
and to Docker.

```
+-----------------------------------------------------------+
|                        Browser                            |
|   +------------------+        +----------------------+    |
|   |  Tutorial UI     |        |  xterm.js terminal   |    |
|   |  (React)         |        |                      |    |
|   +---------+--------+        +----------+-----------+    |
+-------------|-------------------------- -|----------------+
              |  HTTP / REST + SSE         |  WebSocket
              v                            v
+-----------------------------------------------------------+
|                    Backend (Hono, :3001)                  |
|   REST API  |  WebSocket terminals  |  Reverse proxy      |
|   Auth      |  Session manager      |  Event log          |
+--------------------------+--------------------------------+
              |  dockerode (Engine API)  +  docker compose
              v
+-----------------------------------------------------------+
|                      Docker Engine                        |
|   +-------------+   +-------------+   +-------------+      |
|   | Container   |   | Container   |   | Container   | ...  |
|   +-------------+   +-------------+   +-------------+      |
+-----------------------------------------------------------+
              |
              v
+-----------------------------------------------------------+
|              Database (SQLite, Drizzle ORM)               |
+-----------------------------------------------------------+
```

The backend keeps state in two places. The database keeps the durable state. The
memory keeps the live state. The backend rebuilds the live state from the
database and from Docker when it starts.

## Technology stack

| Concern | Choice |
|---|---|
| Frontend framework | React 19 with TanStack Router |
| Data tables in the UI | TanStack Table |
| UI components | Base UI with Tailwind CSS v4 |
| Frontend build tool | Vite |
| In-browser terminal | xterm.js |
| Text editor in the UI | CodeMirror |
| Backend runtime | Node.js |
| HTTP and WebSocket server | Hono with the Node.js adapter |
| Container control | Docker, through `dockerode` and the `docker compose` command |
| Database | SQLite, through `better-sqlite3` and Drizzle ORM |
| Authentication | better-auth, with email, password, and anonymous sign-in |
| Logs | pino |

## Repository structure

```
demoer/
+-- frontend/                 React and Vite application
|   +-- src/
|       +-- components/       Terminal, sidebar, and other components
|       +-- routes/           TanStack Router routes (file-based)
|       +-- lib/              API client and helpers
+-- backend/                  Node.js server
|   +-- index.ts              HTTP, WebSocket, and route setup
|   +-- docker.ts             Docker Engine and Compose control
|   +-- sessions.ts           Session lifecycle and in-memory state
|   +-- terminals.ts          Durable server-owned terminals
|   +-- proxy.ts              Host-based reverse proxy
|   +-- tutorials.ts          Reads tutorial content from disk
|   +-- classes.ts            Classroom and enrollment logic
|   +-- events.ts             In-memory activity event log
|   +-- auth.ts               better-auth setup and role checks
|   +-- db/
|       +-- schema.ts         Drizzle schema
|       +-- migrations/       SQL migrations
+-- content/                  Tutorial content (not tracked in git)
    +-- <slug>/
        +-- config.yml        Tutorial metadata
        +-- container/        docker-compose.yml and optional Dockerfile
        +-- tutorial/         Numbered markdown pages (1.md, 2.md, ...)
```

## Request paths

The backend answers three kinds of request. Each kind uses a different transport.

### REST API

The frontend calls REST endpoints below `/api`. The backend uses these endpoints
for tutorials, sessions, classes, users, and status.

A CORS allow-list protects the API. The backend accepts a credentialed
cross-origin request only from the configured frontend URL. When the reverse proxy
is on, the backend also accepts the proxy domain and its subdomains. The backend
rejects all other origins.

The frontend also opens a Server-Sent Events stream. The backend pushes a message
on this stream when the set of sessions for a user changes. The sidebar updates
without a poll.

### WebSocket terminals

Each terminal uses one WebSocket. The URL carries the session ID, the terminal ID,
and the service name. The backend checks the session owner before it attaches the
socket.

The backend sends container output to the browser as binary frames. The browser
sends keystrokes back as text. A resize message tells the backend the new terminal
size.

### Reverse proxy

The reverse proxy sends browser traffic to a container port. It works for HTTP and
for WebSocket. The next section gives the details.

## Session lifecycle

A session moves through a set of states. The backend keeps the current state in
memory and in the `live_session` row.

| State | Meaning |
|---|---|
| `creating` | The backend pulls images and starts containers. There is no terminal yet. |
| `running` | The containers are up. The user can attach a terminal. |
| `suspended` | The containers are paused. The processes are frozen. |
| `stopped` | The containers are stopped. The disk state stays. |
| `stopping` | The backend removes the containers. This state is short. |

### Start a session

The user opens a tutorial. The backend does these steps:

1. It looks for an existing session for this user and this tutorial. If it finds
   one, it reuses that session.
2. It creates a `live_session` row with the state `creating`.
3. It starts the containers with `docker compose up`. The compose project name is
   `demoer-<sessionId>`.
4. It reads the published ports of each container.
5. It sets the state to `running`.

The backend streams the `docker compose` output to the browser. The browser shows
the pull and start progress.

### Attach a terminal

The user attaches a terminal to a running session. If the session is `suspended`,
the backend unpauses the containers first. If the session is `stopped`, the
backend starts the containers first. The backend then increases a reference count
for the session.

### Suspend and resume

The backend runs an idle sweep every 60 seconds. A session is idle when its
reference count is zero. The idle sweep has two tiers:

- The first tier pauses a `running` session after the idle timeout. The default
  timeout is 30 minutes. This tier frees CPU and memory but keeps the state.
- The second tier stops a `suspended` session after a longer timeout. This tier is
  off by default. Set `SESSION_STOP_TIMEOUT_MINUTES` to turn it on.

A pause freezes the shell and its running command. The terminal survives a pause.
The user comes back and finds the command as it was.

### Reset a session

A reset removes the containers and creates them again. The reset uses the same
compose project and the same session ID. The reset clears the volumes. The session
row and the session identity stay.

### Delete a session

A delete removes the containers, the networks, and the volumes. It also removes the
`live_session` row. A delete is the only path that removes containers permanently.

The backend also deletes sessions in two other cases:

- A class ends. The backend deletes each session of that class.
- A student signs out. The backend deletes each session of that student. The
  anonymous account becomes unreachable, so the containers would leak without this
  step.

### Rebuild state on start

The backend rebuilds the live state each time it starts. It reads the
`live_session` rows and compares them to Docker. It does these steps:

- For each row with live containers, it rebuilds the in-memory session.
- For each row with no containers, it drops the stale row.
- For each compose project with no row, it removes the orphan project.

## Terminals

The backend owns each terminal, not the browser. This design keeps the shell alive
across a network drop or a page reload.

A Docker exec cannot reattach. After its stream closes, the process is unreachable.
The stream close does not stop the process. So a browser-owned exec would leak a
shell on each disconnect. The backend avoids this problem. It holds the exec stream
for the life of the session. A WebSocket attaches to the stream and detaches from
it.

### Output buffer and replay

Each terminal keeps a ring buffer of recent output. The default size is 256 KB. The
backend always reads the container output, even with no client attached. This read
is important. An unread stream fills the internal buffer, and the container process
then blocks on its next write.

A client attaches and the backend replays the whole ring buffer. The client resets
its xterm first and rebuilds the screen from the replay. The backend marks the
start and the end of the replay with a text frame. The client mutes its answers
during the replay, so old device queries do not reach the live shell.

### Terminal limits

The backend limits terminals to protect the host. Each session has a maximum of 20
live terminals. Each session has a maximum of 60 total shell starts. The start
counter returns to zero only when the containers stop.

### Terminals and the session state

The link between a terminal and the session state is exact:

- A pause keeps the terminals. The frozen processes survive.
- A stop, a reset, or a delete removes the terminals. These paths stop the
  processes.

## Reverse proxy

The reverse proxy gives the learner access to a service in a tutorial container.
The proxy sends HTTP and WebSocket traffic to the correct container port.

A tutorial container publishes a port on the loopback address. The compose file
uses the form `ports: ["127.0.0.1::<port>"]`. Docker maps the container port to a
free host port. The backend reads this host port and sends traffic to
`127.0.0.1:<hostPort>`.

The proxy chooses the target from the `Host` header. The host name uses this form:

```
<service>-<port>-<shortId>.<PROXY_HOST_DOMAIN>
```

- `<service>` is the compose service name.
- `<port>` is the container port.
- `<shortId>` identifies the session. It is the session ID with no dashes, cut to
  12 characters.

The proxy tries HTTP first for a new target. If the target speaks HTTPS, the proxy
detects the error and changes to HTTPS. It remembers this choice for the next
request to the same target.

Two environment variables control the proxy:

| Variable | Purpose |
|---|---|
| `PROXY_HOST_ENABLED` | Set to `true` to turn on the reverse proxy. |
| `PROXY_HOST_DOMAIN` | The base domain for the subdomains. |

A production host needs wildcard DNS for `*.<domain>`. It also needs a wildcard TLS
certificate that points at the backend. The file `nginx.conf.template` shows a
reference setup.

## Data model

The system keeps durable state in SQLite. It keeps live state in memory.

### Authentication tables

better-auth owns four tables: `user`, `session`, `account`, and `verification`.
The `user` table holds the role and the ban fields. The roles are `admin`,
`teacher`, `user`, and `student`.

### Classroom tables

Demoer owns four tables:

- `class` holds a class, its teacher, its invite code, and its tutorial list.
- `enrollment` links a user to a class. It holds the temporary display name.
- `tutorial_session` records the tutorial history of a student in a class.
- `live_session` is the source of truth for a live set of containers.

The `live_session` row does not store container IDs. Container IDs change on a
reset or a restart. The backend reads the current IDs from Docker for each session.

### In-memory state

The backend keeps a runtime object for each live session. This object holds the
container map, the port cache, the reference count, and the current state. The
backend rebuilds this object from the `live_session` row on start.

### Activity events

The backend keeps an activity event log in memory. The log is a ring buffer with a
maximum of 2000 events. The log records these events: a user join, a tutorial
start, a tutorial ready, a resume, a pause, a stop, a reset, and a delete. The log
is empty after a restart. An admin sees the log on the events page.

## Users, roles, and classes

The first account to register becomes the admin. Every later account is a normal
user by default.

An admin or a teacher creates a class. A student joins a class with an invite code.
The student receives a temporary display name for the class. The name is valid for
the life of the class.

A teacher opens or closes a class to new students. This is the `join_open` column.
A closed class refuses each new invite-code entry. A student who is already
enrolled keeps access, because the backend tests the enrollment before it tests
this flag. So a page reload continues to work. A closed class stays in operation:
the flag is separate from the class status.

A class has an expiry time. The backend runs a class sweep every 30 seconds. The
sweep ends each class that is past its expiry. The end of a class deletes the
student sessions and the containers.

## Tutorial content format

A tutorial is a directory below `content/`. The directory name is the slug. The
slug uses letters, digits, hyphens, and underscores only. The `content/` directory
is not tracked in git.

A tutorial has three parts:

```
content/<slug>/
+-- config.yml
+-- container/
|   +-- docker-compose.yml
|   +-- Dockerfile          (optional)
+-- tutorial/
    +-- 1.md
    +-- 2.md
```

### config.yml

The `config.yml` file holds the metadata:

```yaml
title: My Tutorial
description: A short description.
difficulty: beginner        # beginner | intermediate | advanced
tags: [shell, linux]
primary: shell              # the default terminal service (optional)
```

### container/docker-compose.yml

The compose file defines the services. Each service is a tutorial container. A
service publishes a port with `ports: ["127.0.0.1::<port>"]` for the reverse proxy.

Labels on a service control the terminal:

| Label | Effect |
|---|---|
| `demoer.shell` | The shell to start. The default is `/bin/sh`. |
| `demoer.user` | The container user for the terminal. The default is the image user. |
| `demoer.workdir` | The start directory for the terminal. The default is the image directory. |
| `demoer.exec` | Set to `false` to hide the service from the terminal tabs. The service still runs. |

The primary service is the default terminal tab. The `primary` field in
`config.yml` names it. The backend uses the first terminal service when the field
is absent.

The backend does not examine the compose file for unsafe settings. It starts what
the file contains. The tutorial author is responsible for the container limits.
Refer to [docs/SECURE-TUTORIALS.md](docs/SECURE-TUTORIALS.md).

### tutorial/ pages

The `tutorial/` directory holds the tutorial pages. Each page is a numbered
markdown file, such as `1.md` and `2.md`. The backend sorts the pages by number.

## Configuration

Environment variables configure the backend:

| Variable | Purpose |
|---|---|
| `BACKEND_PORT` | The port for the backend. The default is 3001. |
| `FRONTEND_URL` | The public URL of the frontend. CORS uses this value. |
| `BETTER_AUTH_URL` | The public URL for authentication. |
| `BETTER_AUTH_SECRET` | The secret for authentication. |
| `DATABASE_URL` | The path to the SQLite database file. |
| `FRONTEND_DIST` | The path to the built frontend files. |
| `MIGRATIONS_DIR` | The path to the SQL migrations. |
| `CONTENT_DIR` | The path to the tutorial content. |
| `PROXY_HOST_ENABLED` | Set to `true` to turn on the reverse proxy. |
| `PROXY_HOST_DOMAIN` | The base domain for the reverse proxy. |
| `SESSION_IDLE_TIMEOUT_MINUTES` | The idle time before a pause. The default is 30. |
| `SESSION_STOP_TIMEOUT_MINUTES` | The idle time before a stop. The default is 0 (off). |
| `MAX_SESSIONS_PER_USER` | The maximum live sessions for one account. The default is 5. |
| `TRUSTED_PROXY_HOPS` | The number of reverse proxies in front of the backend. The default is 1. |
| `LOG_LEVEL` | The log level for pino. |

## Security model

### Trust boundaries

| Boundary | Who is trusted |
|---|---|
| The tutorial content directory | The operator. A compose file can request host access, and the backend starts it. |
| The tutorial container | Nobody. The learner has a root shell in it. |
| The API | The signed-in user, for their own sessions. |

### Access rules

The owner of a session reaches that session. An admin reaches every session. A
teacher reaches only the sessions that started in a class that teacher runs.

Only the owner attaches a terminal. Staff do not.

### Cross-origin rules

Only `FRONTEND_URL` makes cross-origin API requests with credentials. The proxy
subdomains are not permitted, because a learner controls what they serve.

Requests that change state must come from `FRONTEND_URL` when they carry an
`Origin` header. A request with no `Origin` header is permitted, because browsers
always send that header on a cross-origin write. This keeps non-browser clients,
such as the CLI, in operation.

### Rate limits

The limits are per process and in memory. They are not a substitute for an edge
limit in a deployment that runs more than one instance. Each limit uses the client
address that `TRUSTED_PROXY_HOPS` selects from `X-Forwarded-For`.

| Path | Limit | Keyed on | Purpose |
|---|---|---|---|
| `POST /api/classes/join` | 15 each minute | Client address | Stops invite-code guessing. |
| `/api/auth/sign-in…` | 10 each minute | Client address | Stops password guessing. Also limits anonymous account creation. |
| `/api/auth/sign-up…` | 10 each minute | Client address | Stops account-creation floods. |
| `/api/auth/change-password…`, `/api/auth/change-email…` | 10 each minute | Client address | Stops credential-change abuse. |
| `/api/auth/forget-password…`, `/api/auth/reset-password…` | 10 each minute | Client address | Stops reset abuse. |
| `POST /api/sessions` | 10 each minute | Account | A launch starts containers, which is expensive. |

Each path prefix has its own counter. So a flood of sign-up requests does not
prevent a sign-in.

better-auth supplies a rate limiter. Demoer does not use it, for two reasons. It
starts only when `NODE_ENV` is `production`, and demoer does not set `NODE_ENV`.
Also, it finds the client address in a forwarded header only. A deployment with no
reverse proxy sends no such header, so every caller shares one counter.

An invite code has 6 characters from an alphabet of 32. This gives 1,073,741,824
codes. At 15 attempts each minute, one client makes 21,600 attempts each day.

### Session cookies

The `Secure` attribute follows the scheme in `BETTER_AUTH_URL`, or in
`FRONTEND_URL` if `BETTER_AUTH_URL` is empty. An `https` deployment gets `Secure`
cookies, and better-auth adds the `__Secure-` prefix to the cookie name. An `http`
deployment gets cookies without the attribute, because a browser discards a
`Secure` cookie on a plain connection.

### The reverse proxy

The proxy has no authentication. The subdomain contains a 12-character session
identifier, and that identifier is the only control. Any person who has the URL
reaches the container port.

The URL is visible in DNS queries, in the TLS server name, in the `Referer`
header, and in browser history. Therefore a published port is public. Tutorial
authors must publish only necessary ports. Refer to
[docs/SECURE-TUTORIALS.md](docs/SECURE-TUTORIALS.md).

The proxy sends requests only to `127.0.0.1`, and only to a port that Docker
publishes for the container of that session. It does not follow redirects from a
container. It removes demoer's own cookies and the `Authorization` header before
it sends a request to a container, and it limits a container's `Set-Cookie` to
that container's own subdomain.

## Packaging and start

Demoer ships as one self-contained binary. The binary is a Node.js Single
Executable Application. It holds the runtime, the backend, the frontend files, and
the database driver. The target host does not need Node.js.

The binary accepts a `migrate` command. This command applies the pending database
migrations and then stops. The service runs `demoer migrate` before it starts the
server. So an upgrade applies its migrations on each start.

For the package build steps and the release process, see the README.
