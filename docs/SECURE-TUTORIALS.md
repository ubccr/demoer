# Writing Secure Tutorials

This document tells you how to write a tutorial that is safe to run on a shared
host. Read it before you write a `docker-compose.yml` for a tutorial.

Demoer does not check your compose file. It starts what you write. Therefore this
document is the only control. Each rule below tells you what to do, why to do it,
and what to copy.

## Terminology

| Term | Meaning |
|---|---|
| Author | The person who writes a tutorial. |
| Learner | The person who does a tutorial. |
| Host | The machine that runs demoer and all tutorial containers. |
| Service | One container in a tutorial's `docker-compose.yml`. |
| Published port | A container port that demoer maps to a host port. |

## 1. The trust model

The learner has a root shell in the container. This is the point of demoer.

Therefore write every tutorial as if the learner is hostile. Do not think about
what a learner is supposed to do. Think about what a learner is able to do.

Three facts follow from this:

- The container is the security boundary. The compose file is where you set that
  boundary.
- All learners share one host. A tutorial that uses all the memory stops every
  other learner, in every other tutorial.
- The container is not a secret. The learner reads all files, all environment
  variables, and all images in it.

## 2. Set resource limits

**Rule: give every service a memory limit, a CPU limit, and a process limit.**

A container with no process limit lets one command stop the host. This command is
nine characters:

```sh
:(){ :|:& };:
```

Without `pids_limit`, that command makes processes until the host kernel has no
more. Demoer, and all other learners, stop.

Set all three limits on all services:

```yaml
services:
  shell:
    image: alpine:3.21
    mem_limit: 256m
    cpus: "0.5"
    pids_limit: 128
```

The limits are for each service, not for each tutorial. A tutorial with four
services and a 256 MB limit can use 1 GB.

## 3. Remove privileges

**Rule: drop all capabilities, then add back only what the tutorial needs.**

```yaml
services:
  shell:
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
```

`no-new-privileges` stops a `setuid` program in the image from giving the learner
more rights than the container has.

If the tutorial teaches a task that needs one capability, add that one capability.
Do not add `ALL`:

```yaml
    cap_drop:
      - ALL
    cap_add:
      - NET_ADMIN      # only for a networking tutorial
```

**Never use these settings.** Each one gives the learner the host:

| Setting | Result |
|---|---|
| `privileged: true` | The container has all capabilities and all devices. The learner takes the host. |
| `pid: host` | The learner sees and signals every process on the host. |
| `network_mode: host` | The learner reaches every service on the host, and every port bound to loopback. |
| `ipc: host` | The learner reads the shared memory of host processes. |
| `userns_mode: host` | The container user namespace is the host user namespace. |
| A mount of `/var/run/docker.sock` | The learner controls the Docker daemon, and through it the host. |
| A mount of `/`, `/etc`, `/root`, or any host path | The learner reads or writes host files. |

Demoer does not stop you from writing any of these. Nothing warns you. The
tutorial starts and looks correct.

## 4. Control the network

**Rule: give a service no network unless the tutorial needs one.**

A container with outbound access is useful to an attacker. The learner can send
data out, get more tools, or use your host to reach other machines.

If the tutorial does not need a network, remove it:

```yaml
services:
  shell:
    network_mode: none
```

If services must speak to each other but not to the internet, use an internal
network:

```yaml
services:
  app:
    networks: [lesson]
  db:
    networks: [lesson]

networks:
  lesson:
    internal: true       # no route to the internet
```

Use a full network only when the tutorial teaches something that needs the
internet. Say so in a comment, so a later reader knows it is deliberate.

## 5. Publish ports with care

**Rule: publish only the ports the tutorial needs, and bind them to loopback.**

A published port is the only way into a container from outside. Everything else
is closed.

Two facts control how you publish:

- **The reverse proxy has no authentication.** Any person who has the URL reaches
  the port. Demoer does not ask who they are.
- **A published port is public.** Treat all data behind it as public data.

Publish like this:

```yaml
    ports:
      - "127.0.0.1::8080"      # host port chosen by Docker, bound to loopback
```

The `127.0.0.1` prefix keeps the port off the host's public interfaces. Demoer
reaches it through the proxy. Do not use `"8080:8080"` or `"0.0.0.0::8080"`: both
put the container on the internet, around the proxy.

The empty host-port field is also important. See section 7.

For a service that must run but must not give a shell, use the `demoer.exec`
label:

```yaml
  database:
    image: mariadb:11.4
    labels:
      demoer.exec: "false"     # runs, but no terminal tab
```

This removes the terminal tab. It does not remove the container. The learner still
reaches the service over the tutorial network.

## 6. Control mounts, secrets, and images

**Rule: mount content read-only.**

A writable mount of a tutorial directory is shared between sessions. One learner
writes a file. Every later session of that tutorial reads it.

```yaml
    volumes:
      - ./seed-data:/docker-entrypoint-initdb.d:ro    # note :ro
```

Mount only paths inside your own tutorial directory. Never mount a host path from
outside it.

**Rule: put no secrets in a tutorial.**

The learner reads the image, the compose file, and the environment. Use test
values only:

```yaml
    environment:
      MYSQL_ROOT_PASSWORD: "example"      # a throwaway value, not a real secret
```

**Rule: pin the image version.**

```yaml
    image: nginx:1.27-alpine              # good
    image: nginx:latest                   # bad — the content changes without notice
```

A digest is better, because a tag can move:

```yaml
    image: nginx@sha256:...
```

For the strongest guarantee, build the image from a `Dockerfile` in your tutorial
directory and pin the base image in the same way.

## 7. Let Docker choose host ports

**Rule: never write a fixed host port, and never set `container_name`.**

Demoer starts one compose project for each session. Two learners who do the same
tutorial at the same time get two projects.

A fixed host port belongs to one container at a time. So the second learner's
container cannot start:

```yaml
    ports:
      - "127.0.0.1:8000:8000"    # bad — the second session fails to start
      - "127.0.0.1::8000"        # good — Docker picks a free host port
```

`container_name` has the same problem, because a container name is unique on the
host:

```yaml
    container_name: coldfront     # bad — only one session can exist
```

Remove it. Compose gives each container a name that includes the project.

## 8. A hardened template

Copy this file and change it for your tutorial:

```yaml
services:
  shell:
    build: .
    image: demoer-shell

    # Resource limits (section 2)
    mem_limit: 256m
    cpus: "0.5"
    pids_limit: 128

    # Privileges (section 3)
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true

    # Network (section 4). Delete this line if the tutorial needs a network,
    # and use an internal network instead.
    network_mode: none

    # Terminal behaviour
    tty: true
    stdin_open: true
    labels:
      demoer.shell: /bin/bash
```

A tutorial with a web service adds a published port and an internal network:

```yaml
services:
  web:
    image: nginx:1.27-alpine
    mem_limit: 128m
    cpus: "0.25"
    pids_limit: 64
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    networks: [lesson]
    ports:
      - "127.0.0.1::80"          # reachable through the proxy, by anyone with the URL
    volumes:
      - ./site:/usr/share/nginx/html:ro
    tty: true
    stdin_open: true
    labels:
      demoer.shell: /bin/bash

networks:
  lesson:
    internal: true
```

## 9. Checklist

Check each item before you publish a tutorial:

- [ ] Every service has `mem_limit`, `cpus`, and `pids_limit`.
- [ ] Every service has `cap_drop: [ALL]` and `no-new-privileges:true`.
- [ ] No service uses `privileged`, `pid: host`, `network_mode: host`, `ipc: host`,
      or `userns_mode: host`.
- [ ] No mount of `/var/run/docker.sock` or of a host path outside the tutorial
      directory.
- [ ] Every bind mount ends with `:ro`, or you can explain why it does not.
- [ ] Services that need no network use `network_mode: none`. Services that need
      each other use an `internal: true` network.
- [ ] Every published port uses the `"127.0.0.1::<port>"` form. No fixed host
      port. No `container_name`.
- [ ] Only necessary ports are published. You accept that each one is public.
- [ ] Every image tag is pinned to a version or a digest. No `latest`.
- [ ] The tutorial holds no real credential, key, or token.
- [ ] You started the tutorial twice at the same time, and both sessions worked.

## Related documents

- [DESIGN.md](../DESIGN.md) — how demoer works, and the tutorial content format.
- [README.md](../README.md) — installation and the tutorial directory layout.
