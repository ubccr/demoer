import { describe, it, expect } from "vitest"
import { lintCompose, hasBlockingErrors } from "@shared/compose-lint"

/**
 * These rules decide what a tutorial may run on the host, so each dangerous
 * shape gets a case that pins its severity: an author is blocked only by an
 * `error`, and a rule that quietly downgrades to `warning` stops being a
 * control. Importing through the `@shared` alias also proves the one canonical
 * implementation is what the browser gets.
 */

/** A service with every recommended limit, so a case reports only its own rule. */
function hardened(extra: Record<string, unknown> = {}) {
  return {
    image: "alpine:3.21",
    mem_limit: "256m",
    cpus: "0.5",
    pids_limit: 128,
    cap_drop: ["ALL"],
    security_opt: ["no-new-privileges:true"],
    tty: true,
    stdin_open: true,
    ...extra,
  }
}

function lint(svc: Record<string, unknown>, opts = {}) {
  return lintCompose({ services: { app: svc } }, opts)
}

const ids = (findings: { id: string }[]) => findings.map((f) => f.id)

function only(svc: Record<string, unknown>, id: string) {
  const found = lint(svc).filter((f) => f.id === id)
  expect(found, `expected ${id}, got: ${ids(lint(svc)).join(", ") || "none"}`).toHaveLength(1)
  return found[0]!
}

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

    it("flags a Docker socket mount", () => {
      const f = only(hardened({ volumes: ["/var/run/docker.sock:/var/run/docker.sock:ro"] }), "docker-sock-mount")
      expect(f.severity).toBe("error")
    })

    it("flags a host path mount even when read-only", () => {
      expect(only(hardened({ volumes: ["/etc:/host-etc:ro"] }), "host-path-mount").severity).toBe("error")
    })

    it("flags a relative mount that escapes the tutorial directory", () => {
      expect(only(hardened({ volumes: ["../../secrets:/s:ro"] }), "host-path-mount").severity).toBe("error")
    })

    it("flags a long-form host bind", () => {
      const f = only(
        hardened({ volumes: [{ type: "bind", source: "/root", target: "/r", read_only: true }] }),
        "host-path-mount",
      )
      expect(f.severity).toBe("error")
    })
  })

  describe("ports", () => {
    it("flags a bare container port as published on every interface", () => {
      expect(ids(lint(hardened({ ports: ["80"] })))).toEqual(["port-not-loopback"])
    })

    it("flags host:container as both unbound and fixed", () => {
      expect(ids(lint(hardened({ ports: ["8080:80"] })))).toEqual([
        "port-not-loopback",
        "fixed-host-port",
      ])
    })

    it("flags a non-loopback interface", () => {
      expect(ids(lint(hardened({ ports: ["0.0.0.0::80"] })))).toEqual(["port-not-loopback"])
    })

    it("accepts 127.0.0.1 with a Docker-chosen host port", () => {
      expect(lint(hardened({ ports: ["127.0.0.1::80"] }))).toEqual([])
    })

    it("ignores a /tcp suffix", () => {
      expect(lint(hardened({ ports: ["127.0.0.1::80/tcp"] }))).toEqual([])
    })

    it("accepts the long form bound to loopback with no published port", () => {
      expect(lint(hardened({ ports: [{ target: 80, host_ip: "127.0.0.1" }] }))).toEqual([])
    })

    it("flags a long-form published port", () => {
      expect(ids(lint(hardened({ ports: [{ target: 80, host_ip: "127.0.0.1", published: 8080 }] })))).toEqual(
        ["fixed-host-port"],
      )
    })

    it("flags a long form with no host_ip", () => {
      expect(ids(lint(hardened({ ports: [{ target: 80 }] })))).toEqual(["port-not-loopback"])
    })

    // Host port 0 means "Docker chooses", so it is not fixed. The authoring
    // guide documented "0:PORT" for years, so files in the wild still use it;
    // calling it fixed would block a file that runs many sessions concurrently
    // today. It is still flagged for binding every interface.
    it("does not call host port 0 fixed", () => {
      expect(ids(lint(hardened({ ports: ["0:22"] })))).toEqual(["port-not-loopback"])
      expect(ids(lint(hardened({ ports: ["127.0.0.1:0:22"] })))).toEqual([])
      expect(ids(lint(hardened({ ports: [{ target: 22, host_ip: "127.0.0.1", published: 0 }] })))).toEqual(
        [],
      )
    })
  })

  describe("multi-session safety", () => {
    it("flags container_name, which can only exist once on the host", () => {
      expect(only(hardened({ container_name: "app" }), "container-name").severity).toBe("error")
    })

    it("warns about a writable bind mount shared by every session", () => {
      expect(only(hardened({ volumes: ["./data:/data"] }), "writable-bind-mount").severity).toBe("warning")
    })

    it("accepts a read-only relative bind", () => {
      expect(lint(hardened({ volumes: ["./data:/data:ro"] }))).toEqual([])
    })

    it("ignores named and anonymous volumes", () => {
      expect(lint(hardened({ volumes: ["dbdata:/var/lib/db", "/scratch-anon"] }))).not.toContainEqual(
        expect.objectContaining({ id: "writable-bind-mount" }),
      )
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
      expect(ids(findings)).toEqual([id])
      expect(hasBlockingErrors(findings)).toBe(false)
    })

    it("accepts limits declared under deploy.resources", () => {
      const svc = hardened()
      delete (svc as Record<string, unknown>).mem_limit
      delete (svc as Record<string, unknown>).cpus
      delete (svc as Record<string, unknown>).pids_limit
      expect(
        lint({ ...svc, deploy: { resources: { limits: { memory: "256m", cpus: "0.5", pids: 128 } } } }),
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

    it("does not flag an interpolated tag, which is pinned in container/.env", () => {
      expect(lint(hardened({ image: "alpine:${ALPINE_VERSION}" }))).toEqual([])
    })

    it("accepts a registry with a port and a pinned tag", () => {
      expect(lint(hardened({ image: "registry.example.com:5000/org/app:1.2.3" }))).toEqual([])
    })
  })

  describe("credentials in the environment", () => {
    it("warns about a real-looking secret", () => {
      const f = only(hardened({ environment: { DB_PASSWORD: "hunter2correct" } }), "secretish-env")
      expect(f.path).toBe("services.app.environment.DB_PASSWORD")
    })

    it("reads the K=V list form", () => {
      expect(ids(lint(hardened({ environment: ["API_TOKEN=abc123xyz"] })))).toEqual(["secretish-env"])
    })

    it.each(["changeme", "", "<your-token>", "example"])("ignores the placeholder %j", (value) => {
      expect(lint(hardened({ environment: { API_KEY: value } }))).toEqual([])
    })

    it("ignores an interpolated value", () => {
      expect(lint(hardened({ environment: { SECRET_KEY: "${SECRET_KEY}" } }))).toEqual([])
    })

    it("ignores a variable that is not credential-shaped", () => {
      expect(lint(hardened({ environment: { GREETING: "hello" } }))).toEqual([])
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
      // getSessionInfo only opts out on the exact string "false", so "no" attaches.
      expect(ids(lint(hardened({ labels: { "demoer.exec": "no" } })))).toEqual(["bad-demoer-exec"])
    })

    it('accepts demoer.exec: "false" and stops asking for a tty', () => {
      const detached = hardened({ labels: { "demoer.exec": "false" } })
      delete (detached as Record<string, unknown>).tty
      delete (detached as Record<string, unknown>).stdin_open
      // Paired with an attachable service, since a file where nothing is
      // attachable is its own error.
      expect(lintCompose({ services: { db: detached, shell: hardened() } })).toEqual([])
    })

    it("reads the K=V list form of labels", () => {
      expect(ids(lint(hardened({ labels: ["demoer.exec=maybe"] })))).toEqual(["bad-demoer-exec"])
    })
  })

  describe("document shape", () => {
    it("rejects a compose file that is not a mapping", () => {
      expect(ids(lintCompose("services: []"))).toEqual(["invalid-compose"])
    })

    it("rejects a file with no services", () => {
      expect(ids(lintCompose({ services: {} }))).toEqual(["no-services"])
      expect(ids(lintCompose({ version: "3.9" }))).toEqual(["no-services"])
    })

    it("rejects a service that is not a mapping", () => {
      expect(ids(lintCompose({ services: { app: "alpine" } }))).toContain("invalid-service")
    })

    it("rejects a file where every service opts out of a terminal", () => {
      const svc = hardened({ labels: { "demoer.exec": "false" } })
      const findings = lintCompose({ services: { a: svc, b: svc } })
      expect(ids(findings)).toContain("no-attachable-service")
      expect(hasBlockingErrors(findings)).toBe(true)
    })

    it("warns when primary names a service learners cannot attach to", () => {
      const findings = lintCompose(
        {
          services: {
            web: hardened({ labels: { "demoer.exec": "false" } }),
            shell: hardened(),
          },
        },
        { primaryService: "web" },
      )
      const f = findings.find((x) => x.id === "primary-not-attachable")
      expect(f?.severity).toBe("warning")
      expect(f?.message).toContain('"shell" will be used instead')
    })

    it("accepts a primary that is attachable", () => {
      expect(
        lintCompose({ services: { shell: hardened() } }, { primaryService: "shell" }),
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

  describe("hasBlockingErrors", () => {
    it("is true for an error and false for anything less", () => {
      expect(hasBlockingErrors(lint(hardened({ privileged: true })))).toBe(true)
      expect(hasBlockingErrors(lint(hardened({ image: "alpine" })))).toBe(false)
      expect(hasBlockingErrors([])).toBe(false)
    })
  })
})
