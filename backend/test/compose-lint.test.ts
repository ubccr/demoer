import { describe, it, expect } from "vitest"
import { lintCompose } from "../src/tutorials/compose-lint.js"

/** Inputs are in the shape `docker compose config` prints, which is the only shape the rules see. Each dangerous one has a case that pins its severity: a rule that quietly downgrades to `warning` stops blocking authors. */

const projectDir = "/content/demo/container"

/** A service with every recommended limit, so a case reports only its own rule. */
function hardened(extra: Record<string, unknown> = {}) {
  return {
    image: "alpine:3.21",
    mem_limit: "268435456",
    cpus: 0.5,
    pids_limit: 128,
    cap_drop: ["ALL"],
    security_opt: ["no-new-privileges:true"],
    tty: true,
    stdin_open: true,
    ...extra,
  }
}

function lintModel(model: unknown, opts: { primaryService?: string; serviceOrder?: string[] } = {}) {
  return lintCompose(model, { projectDir, ...opts })
}

function lint(svc: Record<string, unknown>) {
  return lintModel({ services: { app: svc } })
}

const ids = (findings: { id: string }[]) => findings.map((f) => f.id)

function only(svc: Record<string, unknown>, id: string) {
  const found = lint(svc).filter((f) => f.id === id)
  expect(found, `expected ${id}, got: ${ids(lint(svc)).join(", ") || "none"}`).toHaveLength(1)
  return found[0]!
}

const bind = (source: string, extra: Record<string, unknown> = {}) => ({ type: "bind", source, target: "/mnt", ...extra })

describe("compose lint", () => {
  it("reports nothing for a fully hardened service", () => {
    expect(lint(hardened())).toEqual([])
  })

  describe("host takeover — must block", () => {
    it("flags privileged", () => {
      expect(only(hardened({ privileged: true }), "privileged").severity).toBe("error")
    })

    it("flags cap_add: ALL as equivalent to privileged", () => {
      expect(only(hardened({ cap_add: ["all"] }), "cap-add-all").severity).toBe("error")
    })

    it("flags network_mode: host", () => {
      expect(only(hardened({ network_mode: "host" }), "host-namespace").severity).toBe("error")
    })

    it.each(["pid", "ipc", "uts", "cgroup"])("flags %s: host", (key) => {
      expect(only(hardened({ [key]: "host" }), "host-namespace").path).toBe(`services.app.${key}`)
    })

    it("flags userns_mode: host", () => {
      expect(only(hardened({ userns_mode: "host" }), "host-namespace").severity).toBe("error")
    })

    it.each(["seccomp=unconfined", "seccomp:unconfined", "apparmor=unconfined"])("flags %s", (opt) => {
      expect(only(hardened({ security_opt: ["no-new-privileges:true", opt] }), "unconfined").severity).toBe("error")
    })

    it("flags host devices", () => {
      expect(only(hardened({ devices: [{ source: "/dev/sda", target: "/dev/sda", permissions: "rwm" }] }), "host-device").severity).toBe("error")
    })

    it("flags a Docker socket mount", () => {
      const f = only(hardened({ volumes: [bind("/var/run/docker.sock", { read_only: true })] }), "docker-sock-mount")
      expect(f.severity).toBe("error")
    })

    it("flags a host path mount even when read-only", () => {
      expect(only(hardened({ volumes: [bind("/etc", { read_only: true })] }), "host-path-mount").severity).toBe("error")
    })

    it("flags the parent of the tutorial directory", () => {
      expect(only(hardened({ volumes: [bind("/content/demo", { read_only: true })] }), "host-path-mount").severity).toBe("error")
    })

    it("flags a build context outside the tutorial directory", () => {
      expect(only(hardened({ build: { context: "/etc" } }), "host-path-mount").path).toBe("services.app.build.context")
      expect(lint(hardened({ build: { context: projectDir } }))).toEqual([])
    })

    it("flags a named volume backed by a host path", () => {
      const model = {
        services: { app: hardened({ volumes: [{ type: "volume", source: "root", target: "/r" }] }) },
        volumes: { root: { driver: "local", driver_opts: { type: "none", o: "bind", device: "/" } } },
      }
      expect(lintModel(model)).toMatchObject([{ id: "host-path-mount", severity: "error", path: "volumes.root" }])
    })

    it.each(["secrets", "configs"])("flags %s read from a host file", (kind) => {
      const model = { services: { app: hardened() }, [kind]: { leak: { file: "/etc/shadow" }, ok: { file: `${projectDir}/token` } } }
      expect(lintModel(model)).toMatchObject([{ id: "host-path-mount", severity: "error", path: `${kind}.leak` }])
    })
  })

  describe("ports", () => {
    it("flags a port with no host_ip as published on every interface", () => {
      expect(ids(lint(hardened({ ports: [{ target: 80 }] })))).toEqual(["port-not-loopback"])
    })

    it("flags a non-loopback interface", () => {
      expect(ids(lint(hardened({ ports: [{ target: 80, host_ip: "0.0.0.0" }] })))).toEqual(["port-not-loopback"])
    })

    it("flags a published port with no interface as both unbound and fixed", () => {
      expect(ids(lint(hardened({ ports: [{ target: 80, published: "8080" }] })))).toEqual([
        "port-not-loopback",
        "fixed-host-port",
      ])
    })

    it("accepts 127.0.0.1 with a Docker-chosen host port", () => {
      expect(lint(hardened({ ports: [{ target: 80, host_ip: "127.0.0.1" }] }))).toEqual([])
    })

    it("flags a fixed port on loopback", () => {
      expect(ids(lint(hardened({ ports: [{ target: 80, host_ip: "127.0.0.1", published: "8080" }] })))).toEqual(["fixed-host-port"])
    })

    // Host port 0 means "Docker chooses", so it is not fixed; it is still flagged for binding every interface.
    it("does not call host port 0 fixed", () => {
      expect(ids(lint(hardened({ ports: [{ target: 22, published: "0" }] })))).toEqual(["port-not-loopback"])
      expect(lint(hardened({ ports: [{ target: 22, host_ip: "127.0.0.1", published: "0" }] }))).toEqual([])
    })
  })

  describe("multi-session safety", () => {
    it("flags container_name, which can only exist once on the host", () => {
      expect(only(hardened({ container_name: "app" }), "container-name").severity).toBe("error")
    })

    it("warns about a writable bind mount shared by every session", () => {
      expect(only(hardened({ volumes: [bind(`${projectDir}/data`)] }), "writable-bind-mount").severity).toBe("warning")
    })

    it("accepts a read-only relative bind", () => {
      expect(lint(hardened({ volumes: [bind(`${projectDir}/data`, { read_only: true })] }))).toEqual([])
    })

    it("ignores named and anonymous volumes", () => {
      expect(
        lint(hardened({ volumes: [{ type: "volume", source: "dbdata", target: "/var/lib/db" }, { type: "volume", target: "/scratch" }] })),
      ).toEqual([])
    })
  })

  describe("resource limits warn but never block", () => {
    it.each([
      ["mem_limit", "missing-mem-limit"],
      ["cpus", "missing-cpus"],
      ["pids_limit", "missing-pids-limit"],
    ])("warns when %s is absent", (key, id) => {
      const svc = hardened()
      delete (svc as Record<string, unknown>)[key]
      const findings = lint(svc)
      expect(findings).toMatchObject([{ id, severity: "warning" }])
    })

    it("accepts limits declared under deploy.resources", () => {
      const svc = hardened()
      delete (svc as Record<string, unknown>).mem_limit
      delete (svc as Record<string, unknown>).cpus
      delete (svc as Record<string, unknown>).pids_limit
      expect(
        lint({ ...svc, deploy: { resources: { limits: { memory: "268435456", cpus: 0.5, pids: 128 } } } }),
      ).toEqual([])
    })
  })

  describe("hardening warnings", () => {
    it("warns when the dangerous default capabilities are not dropped", () => {
      const svc = hardened()
      delete (svc as Record<string, unknown>).cap_drop
      const findings = lint(svc)
      expect(ids(findings)).toEqual(["missing-cap-drop"])
      // The author is told which ones, so the fix is a copy rather than a hunt.
      expect(findings[0]?.message).toContain("NET_RAW, MKNOD, SETFCAP, FSETID")
    })

    it("accepts the four named capabilities in place of ALL", () => {
      expect(
        lint(hardened({ cap_drop: ["NET_RAW", "MKNOD", "SETFCAP", "FSETID"] })),
      ).toEqual([])
    })

    // Lower case is what a copy from the Docker docs gives you.
    it("matches capability names case-insensitively", () => {
      expect(
        lint(hardened({ cap_drop: ["net_raw", "mknod", "setfcap", "fsetid"] })),
      ).toEqual([])
    })

    it("names only the capabilities still missing", () => {
      const findings = lint(hardened({ cap_drop: ["NET_RAW", "MKNOD"] }))
      expect(ids(findings)).toEqual(["missing-cap-drop"])
      expect(findings[0]?.message).toContain("SETFCAP, FSETID")
      expect(findings[0]?.message).not.toContain("NET_RAW")
    })

    // Dropping everything is stronger than the rule asks for, so it passes.
    it("still accepts cap_drop: ALL", () => {
      expect(lint(hardened({ cap_drop: ["ALL"] }))).toEqual([])
    })

    it("warns when no-new-privileges is missing", () => {
      const svc = hardened()
      delete (svc as Record<string, unknown>).security_opt
      expect(ids(lint(svc))).toEqual(["missing-no-new-privileges"])
    })

    it("tolerates whitespace in the no-new-privileges value", () => {
      expect(lint(hardened({ security_opt: ["no-new-privileges: true"] }))).toEqual([])
    })
  })

  describe("images", () => {
    it.each(["alpine", "alpine:latest", "ghcr.io/org/app"])("warns that %s is unpinned", (image) => {
      expect(ids(lint(hardened({ image })))).toEqual(["unpinned-image"])
    })

    it("accepts a registry with a port and a pinned tag", () => {
      expect(lint(hardened({ image: "registry.example.com:5000/org/app:1.2.3" }))).toEqual([])
    })
  })

  describe("demoer labels", () => {
    it("warns about a label demoer does not read", () => {
      const f = only(hardened({ labels: { "demoer.shel": "/bin/sh" } }), "unknown-demoer-label")
      expect(f.severity).toBe("warning")
    })

    it("leaves non-demoer labels alone", () => {
      expect(lint(hardened({ labels: { "com.example.team": "infra" } }))).toEqual([])
    })

    it('warns that a non-"false" demoer.exec still attaches a terminal', () => {
      expect(ids(lint(hardened({ labels: { "demoer.exec": "no" } })))).toEqual(["bad-demoer-exec"])
    })

    it('accepts demoer.exec: "false" and stops asking for a tty', () => {
      const detached = hardened({ labels: { "demoer.exec": "false" } })
      delete (detached as Record<string, unknown>).tty
      delete (detached as Record<string, unknown>).stdin_open
      // Paired with an attachable service, since a file where nothing is attachable is its own error.
      expect(lintModel({ services: { db: detached, shell: hardened() } })).toEqual([])
    })

  })

  describe("document shape", () => {
    it("rejects a file with no services", () => {
      expect(lintModel({ services: {} })).toMatchObject([{ id: "no-services", severity: "error" }])
      expect(ids(lintModel(null))).toEqual(["no-services"])
    })

    it("rejects a file where every service opts out of a terminal", () => {
      const svc = hardened({ labels: { "demoer.exec": "false" } })
      expect(lintModel({ services: { a: svc, b: svc } })).toMatchObject([{ id: "no-attachable-service", severity: "error" }])
    })

    it("warns when primary names a service learners cannot attach to, and names the fallback in file order", () => {
      const findings = lintModel(
        {
          services: {
            alpha: hardened(),
            web: hardened({ labels: { "demoer.exec": "false" } }),
            shell: hardened(),
          },
        },
        { primaryService: "web", serviceOrder: ["web", "shell", "alpha"] },
      )
      const f = findings.find((x) => x.id === "primary-not-attachable")
      expect(f?.severity).toBe("warning")
      expect(f?.message).toContain('"shell" will be used instead')
    })

    it("accepts a primary that is attachable", () => {
      expect(
        lintModel({ services: { shell: hardened() } }, { primaryService: "shell" }),
      ).toEqual([])
    })

    it("suggests a tty for an attachable service that has none", () => {
      const svc = hardened()
      delete (svc as Record<string, unknown>).tty
      delete (svc as Record<string, unknown>).stdin_open
      const findings = lint(svc)
      expect(ids(findings)).toEqual(["missing-tty"])
      expect(findings[0]!.severity).toBe("info")
    })
  })
})
