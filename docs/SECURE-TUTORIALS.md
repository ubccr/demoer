# Writing Secure Tutorials

This document tells you how to write a tutorial that is safe to run on a shared
host. Read it before you write a `docker-compose.yml` for a tutorial.

Demoer does not check your compose file when it starts a session. It starts what
you write.

The compose editor in the browser does check the file, and section 9 describes
that check. But the check finds only the mistakes it knows about, you are
permitted to save past it, and a file that reaches the host another way is never
checked at all. So you remain the control. Each rule below tells you what to do,
why to do it, and what to copy.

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

### The two forms

Compose accepts a second form for these three limits:

```yaml
services:
  shell:
    image: alpine:3.21
    deploy:
      resources:
        limits:
          memory: 256M       # replaces mem_limit
          cpus: "0.5"        # replaces the service-level cpus
          pids: 128          # replaces pids_limit
```

Both forms are in the Compose Specification. Neither one is deprecated. Demoer
accepts both, and the compose editor counts either one as a limit that is set.

This document uses the short keys, for one reason. The `deploy` section belongs
to Swarm. The old Python `docker-compose` command ignored all of it. A file with
its limits in `deploy` therefore ran with no limits, and gave no warning. Demoer
calls `docker compose`, which applies them correctly, but the short keys have
never had this failure.

Do not set both forms on one service. Compose refuses to start a project where
the two values are different:

```
services.shell: can't set distinct values on 'mem_limit' and
'deploy.resources.limits.memory': invalid compose project
```

## 3. Remove privileges

**Rule: drop the four capabilities that Docker gives you and no tutorial needs.**

```yaml
services:
  shell:
    cap_drop:
      - NET_RAW
      - MKNOD
      - SETFCAP
      - FSETID
    security_opt:
      - no-new-privileges:true
```

`no-new-privileges` stops a `setuid` program in the image from giving the learner
more rights than the container has.

### 3.1 Why these four

A capability is one part of the power of root. Docker gives every container
fourteen of them. It does not give the other twenty-some.

Ten of the fourteen let a process act as root **inside its own container**. An
image that starts `sshd`, or that changes to a service account with `gosu`, needs
them to start at all. They keep the learner in the container.

These four reach out of the container, or reach the other learners:

| Capability | What a learner does with it |
|---|---|
| `NET_RAW` | Opens raw and packet sockets. All sessions share a bridge network, so one learner sends false ARP or DNS answers to another learner, and reads their traffic. |
| `MKNOD` | Makes device files. This is one half of a method to read the disk of the host. |
| `SETFCAP` | Puts capabilities on a file. On a shared writable mount, this leaves a program that has privilege of its own. |
| `FSETID` | Keeps the `setuid` bit when you change the mode or the owner of a file that belongs to a different user. Its only use is to keep a `setuid` program alive. |

No image needs these four to start. Remove them from every service. This costs
you nothing, and `NET_RAW` alone is the difference between one bad learner and
all of the learners.

### 3.2 The stronger form, and its cost

`cap_drop: [ALL]` is stronger. It removes all fourteen.

But an image that needs some of the ten then fails to start, and it does not tell
you which one is absent. It gives you a different error each time:

```
error: failed switching to 'munge': operation not permitted
```

That message is the absence of `SETUID` and `SETGID`. You find the next absent
capability only after you correct this one.

Use `cap_drop: [ALL]` when you know what the image does. Then add back the
capabilities it uses:

```yaml
    cap_drop: [ALL]
    cap_add:
      - SETUID            # change to a different user (gosu, su, sshd)
      - SETGID            # the same, and set the group list
      - CHOWN             # change the owner of a file
      - DAC_OVERRIDE      # read or write a file that root does not own
      - FOWNER            # change the mode of a file that root does not own
      - NET_BIND_SERVICE  # listen on a port below 1024
      - SYS_CHROOT        # sshd uses this to separate its privileges
      - AUDIT_WRITE       # sshd and login write a record of the login
      - KILL              # send a signal to a process of a different user
      - SETPCAP           # remove capabilities from itself
```

That list is the fourteen minus the four in section 3.1. It is the most a
tutorial ever needs. Start below it and add only what fails.

### 3.3 Capabilities you must not add

`cap_add` puts back power that Docker removed. Some of these give the learner the
host. Do not add them:

| Capability | Result |
|---|---|
| `SYS_ADMIN` | Mounts file systems, which includes the methods that leave the container. It is equal to `privileged`. |
| `SYS_MODULE` | Loads a kernel module. The learner then runs their own code in the kernel of the host. |
| `SYS_RAWIO` | Reads and writes physical memory, and the ports of the hardware. The learner changes the kernel while it runs. |
| `BPF`, `PERFMON` | Loads BPF programs. On many hosts this reads the memory of the kernel. |
| `DAC_READ_SEARCH` | Reads any file, and opens a file by its handle. With a mount from the host, the learner reads the files of the host. |
| `SYS_PTRACE` | Examines and changes the other processes in the container. It defeats a container that starts as root and then changes to a different user. |
| `NET_ADMIN` | Changes the network of the container: the routes, the interfaces, and the rules. The learner reads and changes the traffic of the other learners. |
| `SYSLOG` | Reads the message buffer of the kernel. This gives the addresses that an attack on the kernel needs. |
| `SYS_TIME` | Sets the clock of the **host**. Docker does not separate the clock. Every session, and every certificate, is affected. |
| `SYS_BOOT` | Stops the host. |
| `SYS_RESOURCE` | Goes past the limits in section 2, which includes your memory limit and your process limit. |
| `IPC_LOCK` | Locks memory that cannot be moved to disk, and goes past the memory limit. |
| `SYS_NICE` | Takes the CPU from the other sessions. |
| `AUDIT_CONTROL` | Turns off the audit record of the host. |
| `LINUX_IMMUTABLE` | Removes the immutable flag from a file on a mount from the host. |

A tutorial that teaches one of these subjects needs a machine of its own. It does
not belong on a shared host.

Two settings do the same damage and are easy to miss:
`security_opt: [seccomp=unconfined]` opens approximately 300 system calls that
Docker blocks, and `security_opt: [apparmor=unconfined]` removes the profile of
the host. Use neither.

### 3.4 A container that is not root needs none of this

A capability has an effect only on a process that runs as root. A service that
starts as a different user has no capabilities, whatever the compose file says:

```yaml
    user: "1000:1000"
    cap_drop: [ALL]
```

Where the image permits it, this is a better control than a list of
capabilities. Not all images permit it: an image that starts `sshd`, or that
writes to a directory owned by root, must start as root.

### 3.5 Settings that give away the host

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
reaches it through the proxy. Do not use `"8080:8080"`, `"0.0.0.0::8080"` or
`"0:8080"`: each one puts the container on the internet, around the proxy. The
last is easy to mistake for the correct form. `"0:8080"` sets the *host port* to
0, which lets Docker choose the port but leaves the bind address at every
interface. Only the `127.0.0.1` prefix limits the bind address.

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

    # Privileges (section 3). Add ALL to this list if you know which
    # capabilities the image needs back; section 3.2 gives that list.
    cap_drop:
      - NET_RAW
      - MKNOD
      - SETFCAP
      - FSETID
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
    cap_drop: [NET_RAW, MKNOD, SETFCAP, FSETID]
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

## 9. The editor checks your compose file

A teacher or an admin can edit a compose file in the browser, at `/authoring`.
This is off until the operator sets `ALLOW_COMPOSE_EDITING=true`. Until then the
editor is read-only for everybody.

The editor knows the Compose specification, so it reports an unknown key or a
wrong type as you type. The rules in this document run on the server, each time
you save. The server checks the file as Docker Compose resolves it, with every
variable replaced by its value, so a setting that is written as `${VAR:-host}`
is checked as `host`. A finding has one of three levels:

| Level | Effect |
|---|---|
| Error | The save stops. Only an admin can continue, and only after they accept each error. A teacher must correct it. |
| Warning | The save continues, and the tutorial starts, so that the author can test it. Publication stops until it is corrected. |
| Info | Advice. |

The levels put the two limits in different places, for a reason. An error is a
rule that no tutorial needs to break, so it stops the save. A warning is work
that is not complete, so it stops the tutorial from reaching a learner. An
author can always save and run their own unfinished work.

An acceptance from an admin permits the save. It does not permit publication:
a tutorial with an error in its compose file stays a draft.

The errors are the ones that break the host or break a second learner:

- `privileged: true`, `cap_add: [ALL]`
- `pid: host`, `network_mode: host`, `ipc: host`, `uts: host`,
  `userns_mode: host`, `cgroup: host`
- a mount of `/var/run/docker.sock`
- a mount of a host path outside the tutorial directory, which includes a named
  volume that a host path backs, a secret or a config that reads a host file,
  and a build context
- `devices`
- `security_opt` with `seccomp=unconfined` or `apparmor=unconfined`
- a fixed host port, or a port that is not bound to `127.0.0.1`
- `container_name`

A file that has no services, or no service with a terminal, is an error as well.
That tutorial would open with nothing in it. So is a file that Docker Compose
does not accept.

Everything else in this document is a warning: a missing memory limit, an
unpinned image, a writable bind mount, and
a service that keeps one of the four capabilities in section 3.1. The check names
the capabilities that are still present, so the correction is a copy.

The check reads `cap_add` only for `ALL`, and it does not look for a credential
in the environment. Section 3.3 and the rule on secrets in section 6 remain your
work.

Three limits of the check are important:

1. **It is a list of known mistakes, not a proof.** A compose file with no
   findings can still be unsafe. The check has no opinion on what your container
   does after it starts.
2. **You can save past an error.** You must accept each error by name first. The
   backend writes that acceptance to the log and to the event log, with your
   account and the tutorial. This is deliberate: an existing tutorial may need an
   exception, and a silent block would push the author to edit the file on disk
   instead, where nothing checks it.
3. **It runs at save time only.** A file that you place in `content/` by hand,
   or that arrives with a package, is started without any check.

Use the checklist below. Do not use the editor in place of it.

## 10. Checklist

Check each item before you publish a tutorial:

- [ ] Every service has `mem_limit`, `cpus`, and `pids_limit`, or the same three
      limits under `deploy.resources.limits`.
- [ ] Every service drops `NET_RAW`, `MKNOD`, `SETFCAP` and `FSETID`, or drops
      `ALL`, and every service has `no-new-privileges:true`.
- [ ] No service adds a capability from the table in section 3.3.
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
- [WRITING-TUTORIALS.md](WRITING-TUTORIALS.md) — writing a tutorial, in the
  browser or on disk.
