# Writing Tutorials

There are two ways to write a tutorial:

- **In the browser.** Go to `/authoring`. The app keeps the tutorial in its
  database. This is the usual way.
- **On disk.** Put files in a directory under `content/`. Then import the
  directory into the database.

A tutorial has four parts, whichever way you write it:

| Part | In the browser | On disk |
| --- | --- | --- |
| Settings (title, tags, …) | a form | `config.yml` |
| Pages | a Markdown editor | `tutorial/1.md`, `2.md`, … |
| Images | an upload panel | files in `tutorial/` |
| Compose file | a YAML editor (see below) | `container/docker-compose.yml` |

Read [Writing Secure Tutorials](SECURE-TUTORIALS.md) before you write a compose
file. It gives the rules that keep one learner away from another learner, and
away from the host.

## Writing in the browser

Teachers and admins go to `/authoring`. The page lists every tutorial: the ones
in the database, and the ones that are only on disk. A disk tutorial is marked
read-only, with a button that imports it.

Any teacher can edit any tutorial. The app records who made a tutorial, and
counts each account's tutorials against `MAX_TUTORIALS_PER_AUTHOR`, but it does
not keep one teacher out of another teacher's work.

A new tutorial starts as a **draft**. A draft is hidden from learners, but
teachers and admins still see it. **Publish** it to make it visible to everyone.
You can unpublish it again at any time; a learner who is already in a session
keeps that session.

### Saving

Nothing is saved automatically. Write as many pages as you want, then press
**Save pages** once. The button saves every page you changed, and it shows how
many are waiting. A page with unsaved changes has a dot beside its name in the
list.

The compose file has its own **Save compose file** button, for the same reason:
each save of that file changes what runs on the host.

Your unsaved work is held in the browser. Moving between pages keeps it, but
closing the tab or reloading the page loses it. The browser gives a warning
first.

Two people can open the same tutorial. The editor shows who else is there. If
the other person saves first, your save stops with a conflict, and the editor
shows you a comparison of the two versions. Nothing is overwritten in silence.
The pages that were saved before the conflict stay saved.

### History

The **History** tab keeps the last five saved versions of each page and of the
compose file. Select a document on the left, then select a version to see what
that save changed. Each version shows who saved it and when.

A version is compared with the version before it, so the list reads as a record
of changes. The newest version is the text that the editor holds now.

Only five versions are kept for each document. A sixth save discards the oldest.
Deleting a page deletes its history.

### The compose editor

The compose file decides what runs on the host. A person who edits one can take
the machine. So the compose editor has two locks:

1. You must be a teacher or an admin.
2. The server must set `ALLOW_COMPOSE_EDITING=true`.

Both are needed. Without them the editor is read-only. It is read-only by
default.

The editor knows the Compose specification, so it marks an unknown key or a
wrong type as you type. The server adds rules of its own each time you save. A finding has one of three levels, and each level
stops something different:

| Level | Example | Effect |
|---|---|---|
| **Error** | `privileged: true`, a Docker socket, a fixed host port | The save stops. Only an admin can continue, and only after they accept each error. The server records that they did. |
| **Warning** | no `pids_limit`, no `cap_drop`, an image with no version | The save continues, and you can start the tutorial to test it. **You cannot publish** until you correct every warning. |
| **Information** | no `tty` | Nothing stops. |

The two levels answer two different questions. An error is a rule that no
tutorial needs to break: it gives the learner the host, or it stops a second
learner from starting the tutorial. A warning is work that is not finished. You
can save unfinished work, and you can run it yourself, but you cannot put it in
front of a class.

An admin who accepts an error can save the file. That is permission to continue
to work, not permission to publish. The tutorial stays a draft until the error
is gone.

Press **Save compose file** to run the checks on the server, even if you changed
nothing. This is how you see the errors in a tutorial you imported from disk. A
file that did not change keeps its revision, and it adds nothing to the history.

The saved compose text lives in the database only. When a learner starts the
tutorial, the app gives that text to Docker and runs it in
`content/<slug>/container/`, so a `build:` section and a `.env` file still
resolve against that directory. After an import, the `docker-compose.yml` in
that directory is no longer read: edit the compose file in the browser.

### Limits

| Limit | Value | Change with |
| --- | --- | --- |
| Page size | 512 KB | — |
| Pages per tutorial | 200 | — |
| Compose file size | 256 KB | — |
| Image size | 2 MB | — |
| Images per tutorial | 20, and 20 MB in total | — |
| Tutorials per account | 100 | `MAX_TUTORIALS_PER_AUTHOR` |

The account limit applies to admins as well.

## Writing on disk

Each tutorial has its own directory under `content/`. The directory name becomes
the tutorial's URL slug.

```
content/
  my-tutorial/
    config.yml                  # Required: settings
    container/
      docker-compose.yml        # Required: the services
      Dockerfile.web            # Optional: images built for this tutorial
    tutorial/
      1.md                      # Pages, numbered
      2.md
      diagram.png               # Images used by the pages
```

Files in `tutorial/` that do not end in `.md` are images. Use them in a page
with a plain relative link:

```markdown
![The three services](diagram.png)
```

PNG, JPEG, GIF and WebP are accepted. The app reads the file to find its type,
so the extension alone does not decide it.

### config.yml

```yaml
title: My Tutorial
description: A short description shown on the tutorial card.
difficulty: beginner    # beginner | intermediate | advanced
tags:
  - docker
  - web
primary: myservice      # The service tab that opens first
```

### Importing a directory

A tutorial on disk runs as soon as it is there. But you cannot edit it in the
browser until it is in the database. Import it:

```bash
demoer import-content                 # every tutorial in CONTENT_DIR
demoer import-content --slug my-tutorial
demoer import-content --dry-run       # report only, write nothing
demoer import-content --publish       # import as published, not as a draft
demoer import-content --overwrite     # replace the database copy
```

The import copies the settings, the pages, the images and the compose text into
the database. It **skips** a tutorial that is already in the database. Only
`--overwrite` replaces one, and that discards the edits made in the browser and
the saved versions. A published tutorial stays published. The import skips a
tutorial whose `config.yml` breaks a rule of the settings form, such as a
`difficulty` that is not `beginner`, `intermediate` or `advanced`.

Imported tutorials are drafts. Publish them in the app, or import with
`--publish`.

Where no interactive step is possible — a container image, for example — set
`DEMOER_AUTO_IMPORT_CONTENT=true` instead. The app then imports at start-up,
with the same rule: it never replaces a tutorial the database already holds.

### What stays on disk

The build context stays on disk. `Dockerfile`s, scripts and seed data under
`content/<slug>/container/` are not copied into the database, and the browser
editor does not show them. A `build:` section in the compose file resolves
against that directory as it always did.

So a tutorial that builds its own images is edited in two places: the pages and
the settings in the browser, the build context on disk.

## docker-compose.yml

A standard Compose file. Each service becomes a terminal tab.

### The demoer labels

Demoer reads four labels. They control the terminal only. They do not change how
the container runs, and Docker ignores them.

```yaml
services:
  myservice:
    image: node:20-alpine
    tty: true
    stdin_open: true
    labels:
      demoer.shell: /bin/sh    # Shell to exec into (default: /bin/sh)
      demoer.user: appuser     # User to exec as, name or uid (default: the image's user)
      demoer.workdir: /app     # Directory to exec in (default: the image's workdir)
      demoer.exec: "true"      # Set "false" to run the service with no terminal tab
```

| Label | Equivalent | Default | Notes |
|---|---|---|---|
| `demoer.shell` | the command `docker exec` runs | `/bin/sh` | Use `/bin/bash` only if the image has it. A missing shell makes the tab fail to open. |
| `demoer.user` | `docker exec -u` | the image's user | A user name, a numeric uid, or `uid:gid`. The user must exist in the container. |
| `demoer.workdir` | `docker exec -w` | the image's workdir | The directory must exist in the container. |
| `demoer.exec` | — | `"true"` | `"false"` runs the service with no terminal. |

`demoer.exec: "false"` is for a service that supports the tutorial but that the
learner does not type into: a database, a queue, a web server behind a published
port. The container still starts, still joins the network, and still serves its
ports. It gets no terminal tab, and no shell can be opened into it.

Three points about `demoer.exec` are easy to get wrong:

- **Only the exact word `false` turns the terminal off.** `"no"`, `"0"` and
  `"off"` all leave the terminal on. The editor gives a warning for a value that
  is not `true` or `false`.
- **Quotes are optional.** Compose changes `false` to `"false"` before demoer
  reads it, so both forms work. Quote the value to make the intent clear.
- **One service must keep its terminal.** A tutorial in which every service sets
  `demoer.exec: "false"` has nothing to attach to, and it does not start. The
  editor reports this as an error.

A label that starts with `demoer.` but is not one of the four does nothing. The
editor gives a warning for it, because such a label is almost always a spelling
mistake in one of the four above.

The tutorial settings name the **primary service**, which is the tab that opens
first. That service must keep its terminal. If it sets `demoer.exec: "false"`,
demoer uses the first service that has a terminal, and the editor gives a
warning.

### Publishing a port

A service that serves HTTP to the learner's browser must **publish its port to
the host**. Let Docker choose the host port, and bind it to loopback:

```yaml
services:
  web:
    image: nginx:1.27-alpine
    tty: true
    stdin_open: true
    ports:
      - "127.0.0.1::80"    # Docker picks a free host port on loopback
    labels:
      demoer.shell: /bin/sh
```

Two parts matter, and each guards against a different failure:

- **The empty host port.** Demoer starts one compose project for each session. A
  fixed host port such as `"8080:80"` belongs to one container at a time, so the
  second learner's container cannot start. An empty field lets Docker choose.
- **The `127.0.0.1` prefix.** It keeps the port off the host's public
  interfaces. Demoer still reaches it, because Demoer runs on the host. Do not
  use `"0:80"` or `"0.0.0.0::80"`: both choose a free port, but both also put
  the container on every interface, around the proxy.

Published ports are found when the session starts, and shown as links in the
sidebar.

**Why `ports` and not `expose`?** `expose` only opens the port between
containers on the same network. Demoer runs on the host, not on that network, so
it cannot reach the port. On macOS this is stricter still: Docker Desktop runs
containers in a Linux VM, and container IPs are not routable from the host at
all.

**Which services need it?** Only the ones the browser must reach. A database or
a sidecar does not.

### The host-based proxy

When the host-based proxy is on, a link uses a subdomain to reach the container:

```
http://{service}-{port}-{shortSessionId}.{domain}:{backendPort}/
```

With `PROXY_HOST_DOMAIN=example.com` and the backend on port 3001, an nginx
service on port 80 is reached at
`http://nginx-80-abc123def456.example.com:3001/`.

Turn it on with:

```env
PROXY_HOST_ENABLED=true
PROXY_HOST_DOMAIN=example.com   # Wildcard DNS must point at the backend
```

This needs wildcard DNS (`*.example.com`) that resolves to the host the backend
runs on. For local work, use `localhost` with
[dnsmasq](https://thekelleys.org.uk/dnsmasq/doc.html) or with `/etc/hosts`.

The proxy is off by default. Port links are then not shown. The ports are still
listed by `GET /api/sessions/:id`, and you can reach them on the host port
Docker chose.

The proxy does not ask who the visitor is. Any person who has the URL reaches
the port. Treat everything behind a published port as public.

## Pages

Pages are Markdown. They support GitHub Flavored Markdown: fenced code blocks,
tables and task lists. On disk they are numbered files (`1.md`, `2.md`, …). In
the browser you add, reorder and delete them in the editor.
