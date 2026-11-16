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
|       |   +-- authoring/    Page editor, settings form, compose editor
|       +-- routes/           TanStack Router routes (file-based)
|       +-- lib/              API client and helpers
|           +-- schemas/      Vendored Compose JSON Schema for the editor
+-- backend/                  Node.js server
|   +-- src/
|   |   +-- index.ts          Command-line subcommands and startup
|   |   +-- app.ts            Middleware, route registration, static files
|   |   +-- server.ts         Listener, sweeps, WebSocket upgrade, shutdown
|   |   +-- config.ts         Port, bind address, and the allowed origin
|   |   +-- auth.ts           better-auth setup and role checks
|   |   +-- permissions.ts    better-auth roles (copied in the frontend)
|   |   +-- admin-bootstrap.ts  First admin account and password links
|   |   +-- classes.ts        Classroom and enrollment logic
|   |   +-- usernames.ts      Invite codes and student display names
|   |   +-- events.ts         Activity event log
|   |   +-- tracking.ts       Per-class record of tutorial starts
|   |   +-- debug.ts          pino loggers
|   |   +-- topic.ts          In-process publish and subscribe
|   |   +-- types.ts          Backend-only types; re-exports shared/types.ts
|   |   +-- routes/
|   |   |   +-- sessions.ts   Session REST routes and their SSE streams
|   |   |   +-- ws.ts         Terminal and container-exec WebSockets
|   |   |   +-- classes.ts    Class REST routes
|   |   |   +-- tutorials.ts  Reader routes for tutorials and their images
|   |   |   +-- authoring.ts  Authoring REST routes and their limits
|   |   |   +-- admin.ts      Status, events, and container logs
|   |   |   +-- me.ts         The caller's account and capabilities
|   |   +-- http/
|   |   |   +-- context.ts    Hono app and request variable types
|   |   |   +-- client-key.ts Client address behind trusted proxies
|   |   |   +-- rate-limit.ts In-memory rate limiter
|   |   |   +-- sse.ts        Queued SSE stream with a heartbeat
|   |   |   +-- guards.ts     Role guards and JSON body validation
|   |   +-- sessions/
|   |   |   +-- sessions.ts   Session lifecycle and in-memory state
|   |   |   +-- docker.ts     Docker Engine and Compose control
|   |   |   +-- terminals.ts  Durable server-owned terminals
|   |   |   +-- proxy.ts      Host-based reverse proxy
|   |   |   +-- probe.ts      Tells an HTTPS upstream from an HTTP one
|   |   |   +-- launch-progress.ts  Launch progress channels
|   |   |   +-- status.ts     Host, Docker, and session status for admins
|   |   +-- tutorials/
|   |   |   +-- tutorials.ts  Reads tutorial content, from the database or disk
|   |   |   +-- tutorial-store.ts   Database reads and writes for tutorials
|   |   |   +-- tutorial-import.ts  Copies disk tutorials into the database
|   |   |   +-- asset-types.ts      Image type detection for uploads
|   |   |   +-- compose-lint.ts     Compose safety rules
|   |   |   +-- config-schema.ts    Rules for tutorial settings
|   |   |   +-- presence.ts   Who else has this tutorial open (SSE)
|   |   +-- db/
|   |       +-- index.ts      Database connection
|   |       +-- schema.ts     Drizzle schema
|   |       +-- migrate.ts    Applies migrations (`pnpm db:migrate`)
|   +-- db/migrations/        SQL migrations
|   +-- scripts/cleanup.ts    Removes leftover session containers and rows
|   +-- test/                 Vitest tests on an in-memory database
|   +-- e2e/                  Tests that run the server against Docker
+-- shared/                   Imported by both the backend and the frontend
|   +-- roles.ts              Role checks
|   +-- types.ts              Types for API responses
+-- deploy/                   Compose file, Traefik config, and entrypoint
+-- docs/                     Guides for tutorial authors
+-- scripts/                  Maintenance scripts, run by hand
+-- content/                  Tutorial content on disk (not tracked in git)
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

The authoring editor opens a second Server-Sent Events stream. This stream
carries presence: who else has the tutorial open, and which document they are
on. It carries no document text. The design uses SSE and not a WebSocket,
because the traffic is one-way and small. A collaborative editing layer would
need a two-way transport, and nothing here prevents one later.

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
   one, it returns that session.
2. It creates a `live_session` row with the state `creating`, and answers the
   request at once with the session ID.
3. In the background, it starts the containers with `docker compose up`. The
   compose project name is `demoer-<sessionId>`. The compose text goes to
   `docker compose` on standard input, and the command runs in
   `content/<slug>/container/`, so a `build:` section and `.env` resolve there.
4. It lists the containers of the project. It reads the terminal labels and the
   published ports from that list.
5. It sets the state to `running`.

The browser opens one Server-Sent Events stream for the session ID while the
state is `creating`. The stream carries the `docker compose` output and ends
with `ready` or `error`. The backend replays the stream from the start, so a
browser that connects late or reconnects misses nothing. A launch that fails
removes its session.

Every later command (pause, unpause, stop, start, down) names the compose
project only. Compose finds the containers, networks and volumes by label, so
none of these commands needs the compose file.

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

The proxy decides between HTTP and HTTPS on the first request to a target. It
attempts a TLS handshake: a completed handshake means HTTPS, and anything else
means HTTP. It remembers the answer until the session's ports can change. A
plain-HTTP service that ignores the handshake costs that first request one
second.

Two environment variables control the proxy:

| Variable | Purpose |
|---|---|
| `PROXY_HOST_ENABLED` | Set to `true` to turn on the reverse proxy. |
| `PROXY_HOST_DOMAIN` | The base domain for the subdomains. |

A production host needs wildcard DNS for `*.<domain>`. It also needs a wildcard TLS
certificate that points at the backend. The files in `deploy/` show a reference
setup with Traefik.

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

### Authoring tables

Demoer owns four more tables. They hold the tutorials that authors write in the
browser:

- `tutorial` holds the settings, the compose text, and the publication status.
  The primary key is a surrogate `id`, not the slug, so a rename keeps the pages
  and the images.
- `tutorial_page` holds one page. The `position` column is a dense ordinal from
  1 to N. A reorder rewrites every position in one transaction.
- `tutorial_asset` holds one image, as a blob. The lookup is an exact match on
  the tutorial and the name, so there is no path to traverse. The content type
  comes from the first bytes of the file, never from the client.
- `document_revision` holds the last few saved versions of a page or of the
  compose file, for the History tab.

### Saving

Both editors save only when the author asks. Pages were saved automatically
before, which put a write on the network for every pause in typing and made the
number of saved versions a function of typing speed.

Page drafts therefore live above the editor that produced them, keyed by page
id, because the editor is mounted only for the page being read. One button saves
every changed page, one request each, in sequence. A conflict stops the run: the
pages already written stay written, and the author is shown the page that
failed. Drafts are held in memory only, so the tab warns before it closes with
unsaved work.

The compose rules run on the server only: when the editor opens, on each save,
and at publication. The browser shows the findings of the last save and has no
copy of the rules. The server does not lint the text the author typed. It asks
`docker compose config` for the model that a launch would start, in the
tutorial's container directory, and lints that. By then compose has interpolated
every variable, merged `extends` and `include`, and expanded every short form, so
`privileged: "true"` or `network_mode: "${MODE:-host}"` is seen for what it is.
A file that compose rejects is one error, with the message from compose.

### Document history

One table serves both kinds of document. A row records the text as saved, so the
newest row is always equal to what the editor holds. This costs one duplicate
copy of the current text, and it makes every row in the list mean the same
thing: a version that somebody saved.

The write happens in the same transaction as the update itself. A save that
loses the revision race writes no version, and a save that wins always writes
one.

Only the newest **five** versions of each document are kept. The prune runs on
each write, and it orders by `rev`, not by the time. A revision number is unique
and increases inside one document, because each update matches on the previous
value; two saves in the same second carry the same time, which would make the
order arbitrary.

This is a working window, not an audit log. A page can hold 512 KB and a
tutorial can hold 200 pages, so an unlimited history would become larger than
everything else in the database. The event log records that a save happened; the
history records what the text was.

A revision is read through the tutorial that owns it. An identifier from a
different tutorial reads as absent, and a page identifier that belongs to a
different tutorial reads as absent. Deleting a page deletes its history with it,
through the foreign key.

Pages and images are removed with their tutorial, by cascade.

### Revisions and conflicts

An author saves against a revision number. The save succeeds only if that number
is still current. If it is not, the server answers 409 and includes the current
document. The editor then shows the newer text. No save overwrites another save
in silence.

The `tutorial` row holds three counters, not one: `config_rev`, `compose_rev`,
and `pages_rev`. Each page holds its own `rev`. So a compose edit does not
conflict with a correction to page 2.

### Where the compose text lives

The database holds the compose text of a tutorial that was written or imported
in the browser. There is no copy of it on disk: a launch passes the text to
`docker compose` on standard input. A `docker-compose.yml` that remains in
`content/<slug>/container/` after an import is not read again.

A tutorial with no database row launches from its `docker-compose.yml`.

### In-memory state

The backend keeps a runtime object for each live session. This object holds the
container map, the terminal settings of each service, the port cache, the
reference count, and the current state. On start, the backend rebuilds this
object from the `live_session` row and from the containers that Docker reports.
The shell, the user and the start directory of a terminal come from the
container labels, so they are not stored.

### Activity events

The backend keeps an activity event log in memory. The log is a ring buffer with a
maximum of 2000 events. The log records these events: a user join, a tutorial
start, a tutorial ready, a resume, a pause, a stop, a reset, and a delete. The log
is empty after a restart. An admin sees the log on the events page.

## Users, roles, and classes

The server creates the admin account. On start, if no admin can sign in, it
creates the account `admin@demoer.local` (or `ADMIN_EMAIL`, if set) and logs a one-time link to
`/set-password`. The link carries a better-auth reset-password token. The commands
`demoer create-admin` and `demoer reset-link` issue the same kind of link. An
account that registers is a normal user. It is created banned, with the reason
"Pending administrator approval", and registration does not sign it in. An
admin enables it on the users page, which marks these accounts as awaiting
approval.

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

A tutorial comes from one of two places: a row in the database, or a directory
below `content/`. The database wins. The backend reads the row for a slug first,
and reads the directory only when there is no row.

The slug uses lowercase letters, digits, hyphens, and underscores only, and is
at most 64 characters. A directory whose name breaks this rule is ignored. The `content/`
directory is not tracked in git.

### On disk

A disk tutorial has three parts:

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

A label may use the map form or the list form of `labels:`. The backend reads
labels from the running containers, not from the compose text.

The backend does not examine the compose file at launch. It starts what the file
contains. The compose editor does examine it, but that check happens at save
time, and an author may accept an error and save anyway. A file that reached
disk another way was never checked at all. The tutorial author is responsible
for the container limits. Refer to
[docs/SECURE-TUTORIALS.md](docs/SECURE-TUTORIALS.md), and to
[docs/WRITING-TUTORIALS.md](docs/WRITING-TUTORIALS.md) for the author's guide.

### tutorial/ pages

The `tutorial/` directory holds the tutorial pages. Each page is a numbered
markdown file, such as `1.md` and `2.md`. The backend sorts the pages by number.

Files in `tutorial/` that do not end in `.md` are images. The import reads them
as tutorial assets.

### In the database

An author writes a tutorial in the browser at `/authoring`. The pages, the
settings, the images, and the compose text go into the database.

The build context stays on disk. `Dockerfile`s, `.env`, scripts, and seed data
below `content/<slug>/container/` are never copied into the database, and the
editor does not show them. A tutorial that builds its own images is therefore
edited in two places.

### Import

The `demoer import-content` command copies the disk tutorials into the database.
It accepts `--slug`, `--dry-run`, `--overwrite`, and `--publish`. It skips a slug
that the database already holds, unless `--overwrite` is given. Imported
tutorials are drafts. A replaced tutorial keeps its author and stays published
if it was; its history is discarded. The import applies the rules of the
settings form to `config.yml` and skips a tutorial that fails them. Each
tutorial is written in one transaction.

`DEMOER_AUTO_IMPORT_CONTENT=true` runs the same import at start-up, for a
deployment where no interactive step is possible. It has the same skip rule, so
an edit made in the app is never lost.

A disk tutorial that is not imported still runs. It is read-only in the editor,
and the authoring list marks it as such.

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
| `TRUSTED_PROXY_ADDRS` | The addresses of reverse proxies on another machine. Empty by default. |
| `ALLOW_COMPOSE_EDITING` | Set to `true` to let a teacher or an admin edit a compose file in the browser. The default is `false`. |
| `DEMOER_AUTO_IMPORT_CONTENT` | Set to `true` to import `CONTENT_DIR` at start-up. The default is `false`. |
| `MAX_TUTORIALS_PER_AUTHOR` | The maximum tutorials for one account. The default is 100. |
| `LOG_LEVEL` | The log level for pino. |

## Security model

### Trust boundaries

| Boundary | Who is trusted |
|---|---|
| The tutorial content directory | The operator. A compose file can request host access, and the backend starts it. |
| The tutorial container | Nobody. The learner has a root shell in it. |
| The API | The signed-in user, for their own sessions. |
| A tutorial page or setting | A teacher or an admin. The content is text and images, and it runs nothing on the host. |
| A compose file written in the browser | A teacher or an admin, and only when the operator turns the editor on. An author of a compose file decides what runs on the host. |
| A compose file that still has errors | The admins. Accepting an error is what the role separates, not the editing. |

The last two rows are why the compose editor has two locks. The user must be a
teacher or an admin, and `ALLOW_COMPOSE_EDITING` must be `true`. The server tests
both on each save, and does not rely on what it told the browser. The default is
off, so an account alone does not reach the host.

The editor also runs a set of checks. It refuses a privileged container, a
mounted Docker socket, a host path, and a host namespace. These checks reduce
mistakes. They do not make an unsafe compose file safe.

The level of a finding decides what stops:

- An **error** stops the save. Only an admin can accept one and save the file,
  and the backend records each acceptance in the log and in the event log. A
  teacher who sends the same acceptance gets the same refusal, because the
  server tests the role and does not read the acceptance list from anybody else.
- A **warning** stops nothing on the save path, and nothing on the launch path.
  It stops **publication**. The publish route lints the saved text again and
  refuses while any error or warning is left.

This puts the strict limit where the learners are. An author saves and runs
unfinished work; a class never sees it. An acceptance from an admin is therefore
permission to continue, not permission to publish: the errors are counted again
at publication, whether they were accepted or not.

### Access rules

The owner of a session reaches that session. An admin reaches every session. A
teacher reaches only the sessions that started in a class that teacher runs.

Only the owner attaches a terminal. Staff do not.

A teacher or an admin edits any tutorial. There is no per-tutorial owner check.
The `author_id` column records who made the tutorial, and
`MAX_TUTORIALS_PER_AUTHOR` counts against it, but it does not restrict who
edits.

A draft is hidden from a learner. A teacher and an admin see it. A learner who
already has a session for that tutorial keeps the session, so an unpublish does
not interrupt work in progress.

### Cross-origin rules

Only `FRONTEND_URL` makes cross-origin API requests with credentials. The proxy
subdomains are not permitted, because a learner controls what they serve.

Requests that change state must come from `FRONTEND_URL` when they carry an
`Origin` header. A request with no `Origin` header is permitted, because browsers
always send that header on a cross-origin write. This keeps non-browser clients,
such as the CLI, in operation.

This rule includes `/api/auth/*`. better-auth makes its own `trustedOrigins`
check, but that check runs only when the request carries a `Cookie` header.
`sign-in/anonymous` also has no fetch-metadata check. Thus a cross-site `POST`
with no cookie reached it, and the `Set-Cookie` in the reply replaced the session
of the browser that was made to send it.

### Rate limits

The limits are per process and in memory. They are not a substitute for an edge
limit in a deployment that runs more than one instance. Each limit uses the client
address that `TRUSTED_PROXY_HOPS` selects from `X-Forwarded-For`.

The backend reads `X-Forwarded-For` only when the connection comes from the local
host or from an address in `TRUSTED_PROXY_ADDRS`. A private address is not
trusted by default: a client on the same network that reaches the backend
directly could write the header itself. A
caller that reaches the backend directly gets the address of its own socket. This
keeps the default of 1 hop safe on a server that has no proxy in front: without
this rule, such a caller selects its own rate-limit bucket with a header that it
writes itself, and all of the limits below stop working.

| Path | Limit | Keyed on | Purpose |
|---|---|---|---|
| `POST /api/classes/join` | 15 each minute | Client address | Stops invite-code guessing. |
| `/api/auth/sign-in…` | 10 each minute | Client address | Stops password guessing. Also limits anonymous account creation. |
| `/api/auth/sign-up…` | 10 each minute | Client address | Stops account-creation floods. |
| `/api/auth/change-password…`, `/api/auth/change-email…` | 10 each minute | Client address | Stops credential-change abuse. |
| `/api/auth/forget-password…`, `/api/auth/reset-password…` | 10 each minute | Client address | Stops reset abuse. |
| `POST /api/sessions` | 10 each minute | Account | A launch starts containers, which is expensive. |
| `POST /api/authoring/…` | 120 each minute | Account | Every authoring write. An editor saves often, so this is high. |
| `POST /api/authoring/tutorials/:slug/compose` | 30 each minute | Account | A compose save also writes a file to disk. |
| `POST /api/authoring/tutorials/:slug/assets` | 20 each minute | Account | An upload puts a 2 MB blob in the database. |

The authoring limits are keyed on the account, not on the client address,
because every authoring route needs a signed-in teacher first. The compose limit
and the asset limit apply after the general authoring limit, so a compose save
counts against both.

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
