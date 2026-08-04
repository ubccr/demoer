/**
 * Compose file checks for tutorial authors.
 *
 * IMPORTANT: this module must import nothing but types.
 *
 * It is the canonical implementation for both sides — the backend imports it
 * directly, the browser through a Vite alias — so it cannot depend on `fs`, on
 * js-yaml, or on any browser API. It takes an already-parsed plain object and
 * reports findings by JSON path (`services.web.ports[0]`); each side maps those
 * paths to positions with its own parser.
 *
 * The rules come from docs/SECURE-TUTORIALS.md, which until now was the only
 * control: nothing in demoer inspected a compose file, so a tutorial that hands
 * the host to the learner started and looked correct. These checks do not make
 * an unsafe compose file safe — they make the known-dangerous shapes visible at
 * the moment someone writes one.
 */

export type LintSeverity = "error" | "warning" | "info";

export interface LintFinding {
  id: string;
  severity: LintSeverity;
  /** JSON path into the compose document, e.g. "services.web.ports[0]". */
  path: string;
  message: string;
  /** Which section of docs/SECURE-TUTORIALS.md explains it. */
  doc?: string;
}

type Dict = Record<string, unknown>;

function isDict(v: unknown): v is Dict {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asArray(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  return v === undefined || v === null ? [] : [v];
}

function str(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

const HOST_NAMESPACE_KEYS = ["pid", "ipc", "uts", "cgroup"] as const;

/**
 * The capabilities Docker grants every container that no tutorial needs.
 *
 * Docker's default set has fourteen. Ten of them let a process act as root
 * inside its own container, which is what an image that starts sshd or drops
 * privileges with gosu needs. These four reach further:
 *
 * - NET_RAW  — raw and packet sockets. Sessions share a bridge network, so this
 *              is one learner spoofing ARP or DNS at another. The most valuable
 *              of the four, and the least obvious, because it is on by default.
 * - MKNOD    — create device nodes. Half of a host-disk escape, and no tutorial
 *              workload makes devices.
 * - SETFCAP  — set file capabilities. On a shared writable mount this plants a
 *              binary that carries privilege of its own.
 * - FSETID   — keep setuid and setgid bits through chmod and chown of a file
 *              you do not own. It exists to keep a setuid binary alive.
 *
 * Dropping these four costs an author nothing: no image needs them to start.
 */
const MUST_DROP_CAPS = ["NET_RAW", "MKNOD", "SETFCAP", "FSETID"] as const;

/**
 * Host port `0` asks Docker to choose, exactly as an empty host port does, so it
 * is not a fixed port. The authoring guide documented `"0:PORT"` for years, and
 * shipped tutorials use it, so calling it fixed would be both wrong and a block
 * on files that already work.
 */
function isFixedHostPort(hostPort: string): boolean {
  return hostPort !== "" && hostPort !== "0";
}

/**
 * A published port is safe only when it binds loopback and lets Docker pick the
 * host port. `"127.0.0.1::80"` is right; `"8080:80"` collides on the second
 * concurrent session, and `"0.0.0.0::80"` or a bare `"80"` exposes the host.
 */
function lintPort(entry: unknown, path: string, out: LintFinding[]): void {
  // Long form: { target, published, host_ip, mode }
  if (isDict(entry)) {
    const hostIp = str(entry.host_ip);
    if (hostIp && hostIp !== "127.0.0.1") {
      out.push({
        id: "port-not-loopback",
        severity: "error",
        path,
        message: `host_ip is ${hostIp}. Publish on 127.0.0.1 so the port is reachable only through the demoer proxy.`,
        doc: "5",
      });
    } else if (!hostIp) {
      out.push({
        id: "port-not-loopback",
        severity: "error",
        path,
        message:
          "No host_ip, so this port binds every interface. Set host_ip: 127.0.0.1.",
        doc: "5",
      });
    }
    if (isFixedHostPort(str(entry.published))) {
      out.push({
        id: "fixed-host-port",
        severity: "error",
        path,
        message: `A fixed host port (${str(entry.published)}) can be used by one session at a time. Remove it and let Docker choose.`,
        doc: "7",
      });
    }
    return;
  }

  const s = str(entry);
  if (!s) return;
  // Short form: [host_ip:][host_port:]container_port[/proto]
  const parts = s.replace(/\/(tcp|udp|sctp)$/i, "").split(":");

  if (parts.length === 1) {
    out.push({
      id: "port-not-loopback",
      severity: "error",
      path,
      message: `"${s}" publishes on every interface. Use "127.0.0.1::${parts[0]}".`,
      doc: "5",
    });
    return;
  }

  if (parts.length === 2) {
    // "host:container" — no interface given, so it binds everything.
    out.push({
      id: "port-not-loopback",
      severity: "error",
      path,
      message: `"${s}" publishes on every interface. Use "127.0.0.1::${parts[1]}".`,
      doc: "5",
    });
    if (isFixedHostPort(parts[0] ?? "")) {
      out.push({
        id: "fixed-host-port",
        severity: "error",
        path,
        message: `Host port ${parts[0]} is fixed, so only one session can run this tutorial. Use "127.0.0.1::${parts[1]}".`,
        doc: "7",
      });
    }
    return;
  }

  // "ip:host:container"
  const [ip, hostPort, containerPort] = parts;
  if (ip !== "127.0.0.1") {
    out.push({
      id: "port-not-loopback",
      severity: "error",
      path,
      message: `"${s}" binds ${ip || "every interface"}. Use 127.0.0.1 so only the demoer proxy can reach it.`,
      doc: "5",
    });
  }
  if (isFixedHostPort(hostPort ?? "")) {
    out.push({
      id: "fixed-host-port",
      severity: "error",
      path,
      message: `Host port ${hostPort} is fixed, so only one session can run this tutorial. Use "127.0.0.1::${containerPort}".`,
      doc: "7",
    });
  }
}

function lintVolume(entry: unknown, path: string, out: LintFinding[]): void {
  let source = "";
  let readOnly = false;
  let isBind = true;

  if (isDict(entry)) {
    source = str(entry.source);
    readOnly = entry.read_only === true;
    isBind = str(entry.type || "bind") === "bind";
  } else {
    const s = str(entry);
    if (!s) return;
    const parts = s.split(":");
    // A single segment is an anonymous volume, not a bind mount.
    if (parts.length < 2) return;
    source = parts[0] ?? "";
    readOnly = parts[parts.length - 1] === "ro";
    // A source with no "/" or "." is a named volume.
    isBind =
      source.startsWith("/") ||
      source.startsWith(".") ||
      source.startsWith("~");
  }

  if (!isBind || !source) return;

  if (source.includes("docker.sock")) {
    out.push({
      id: "docker-sock-mount",
      severity: "error",
      path,
      message:
        "Mounting the Docker socket gives the learner control of the daemon, and through it the host.",
      doc: "3",
    });
    return;
  }

  if (source.startsWith("/") || source.startsWith("~")) {
    out.push({
      id: "host-path-mount",
      severity: "error",
      path,
      message: `Mounting the host path ${source} lets the learner read or write host files.`,
      doc: "3",
    });
    return;
  }

  if (source.includes("..")) {
    out.push({
      id: "host-path-mount",
      severity: "error",
      path,
      message: `${source} escapes the tutorial directory.`,
      doc: "6",
    });
    return;
  }

  if (!readOnly) {
    out.push({
      id: "writable-bind-mount",
      severity: "warning",
      path,
      // Every session of a tutorial mounts the same directory, so a write by
      // one learner is visible to all the others.
      message: `${source} is mounted writable and is shared by every session of this tutorial. Add :ro unless learners must write to it.`,
      doc: "6",
    });
  }
}

function lintService(name: string, svc: unknown, out: LintFinding[]): boolean {
  const base = `services.${name}`;
  if (!isDict(svc)) {
    out.push({
      id: "invalid-service",
      severity: "error",
      path: base,
      message: `Service "${name}" is not a mapping.`,
    });
    return false;
  }

  if (svc.privileged === true) {
    out.push({
      id: "privileged",
      severity: "error",
      path: `${base}.privileged`,
      message:
        "A privileged container has every capability and every device. The learner takes the host.",
      doc: "3",
    });
  }

  if (str(svc.network_mode) === "host") {
    out.push({
      id: "host-namespace",
      severity: "error",
      path: `${base}.network_mode`,
      message:
        "network_mode: host reaches every service on the host, including ports bound to loopback.",
      doc: "3",
    });
  }
  if (svc.userns_mode !== undefined && str(svc.userns_mode) === "host") {
    out.push({
      id: "host-namespace",
      severity: "error",
      path: `${base}.userns_mode`,
      message:
        "userns_mode: host makes the container user namespace the host's.",
      doc: "3",
    });
  }
  for (const key of HOST_NAMESPACE_KEYS) {
    if (str(svc[key]) === "host") {
      out.push({
        id: "host-namespace",
        severity: "error",
        path: `${base}.${key}`,
        message: `${key}: host shares the host's ${key} namespace with the learner.`,
        doc: "3",
      });
    }
  }

  const capAdd = asArray(svc.cap_add).map((c) => str(c).toUpperCase());
  if (capAdd.includes("ALL")) {
    out.push({
      id: "cap-add-all",
      severity: "error",
      path: `${base}.cap_add`,
      message: "cap_add: ALL is equivalent to privileged.",
      doc: "3",
    });
  }

  if (svc.container_name !== undefined) {
    out.push({
      id: "container-name",
      severity: "error",
      path: `${base}.container_name`,
      message:
        "A container name must be unique on the host, so only one session of this tutorial could run at a time.",
      doc: "7",
    });
  }

  asArray(svc.ports).forEach((p, i) => lintPort(p, `${base}.ports[${i}]`, out));
  asArray(svc.volumes).forEach((v, i) =>
    lintVolume(v, `${base}.volumes[${i}]`, out),
  );

  // Resource limits. Compose accepts either the short keys or deploy.resources.
  const deployLimits =
    isDict(svc.deploy) &&
    isDict(svc.deploy.resources) &&
    isDict(svc.deploy.resources.limits)
      ? (svc.deploy.resources.limits as Dict)
      : {};
  if (svc.mem_limit === undefined && deployLimits.memory === undefined) {
    out.push({
      id: "missing-mem-limit",
      severity: "warning",
      path: base,
      message:
        "No memory limit, so this container can exhaust the host's RAM for everyone.",
      doc: "2",
    });
  }
  if (svc.cpus === undefined && deployLimits.cpus === undefined) {
    out.push({
      id: "missing-cpus",
      severity: "warning",
      path: base,
      message:
        "No CPU limit, so this container can starve every other session.",
      doc: "2",
    });
  }
  if (svc.pids_limit === undefined && deployLimits.pids === undefined) {
    out.push({
      id: "missing-pids-limit",
      severity: "warning",
      path: base,
      message:
        "No process limit, so a fork bomb in this container takes down the host.",
      doc: "2",
    });
  }

  const capDrop = asArray(svc.cap_drop).map((c) => str(c).toUpperCase());
  if (!capDrop.includes("ALL")) {
    // `cap_drop: [ALL]` is the stronger setting, and it satisfies this rule. But
    // it is not what the rule asks for: dropping everything makes the author
    // find out, one failed start at a time, which of the fourteen their image
    // needs back. The danger is in four of the fourteen, so name those four and
    // leave the rest alone. See MUST_DROP_CAPS.
    const missing = MUST_DROP_CAPS.filter((cap) => !capDrop.includes(cap));
    if (missing.length > 0) {
      out.push({
        id: "missing-cap-drop",
        severity: "warning",
        path: base,
        message: `Docker gives every container ${missing.join(", ")}. Add cap_drop: [${missing.join(", ")}].`,
        doc: "3",
      });
    }
  }

  const securityOpt = asArray(svc.security_opt).map((s) => str(s));
  if (
    !securityOpt.some((s) => s.replace(/\s/g, "") === "no-new-privileges:true")
  ) {
    out.push({
      id: "missing-no-new-privileges",
      severity: "warning",
      path: base,
      message:
        'Add security_opt: ["no-new-privileges:true"] so setuid binaries cannot raise privilege.',
      doc: "3",
    });
  }

  const image = str(svc.image);
  // A ${VAR} interpolation is usually a version pinned in container/.env, which
  // this editor does not show — so it must not be reported as unpinned.
  if (image && !image.includes("${")) {
    const tag = image.split("/").pop()?.split(":")[1];
    if (!tag || tag === "latest") {
      out.push({
        id: "unpinned-image",
        severity: "warning",
        path: `${base}.image`,
        message: `${image} is not pinned to a version, so the tutorial can change without warning.`,
        doc: "6",
      });
    }
  }

  // demoer's own labels. getSessionInfo only treats the exact lowercase string
  // "false" as an opt-out, so demoer.exec: "no" silently means *attached*.
  const labels = isDict(svc.labels)
    ? Object.entries(svc.labels).map(
        ([k, v]) => [k, str(v)] as [string, string],
      )
    : asArray(svc.labels).map((l) => {
        const s = str(l);
        const i = s.indexOf("=");
        return (i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + 1)]) as [
          string,
          string,
        ];
      });

  const KNOWN = new Set([
    "demoer.exec",
    "demoer.shell",
    "demoer.user",
    "demoer.workdir",
  ]);
  let attachable = true;
  for (const [key, value] of labels) {
    if (!key.startsWith("demoer.")) continue;
    if (!KNOWN.has(key)) {
      out.push({
        id: "unknown-demoer-label",
        severity: "warning",
        path: `${base}.labels.${key}`,
        message: `${key} is not a demoer label and has no effect. Expected one of: ${[...KNOWN].join(", ")}.`,
      });
      continue;
    }
    if (key === "demoer.exec") {
      const v = value.toLowerCase();
      if (v === "false") attachable = false;
      else if (v !== "true") {
        out.push({
          id: "bad-demoer-exec",
          severity: "warning",
          path: `${base}.labels.demoer.exec`,
          message: `demoer.exec must be "true" or "false". "${value}" is treated as true, so this service still gets a terminal.`,
        });
      }
    }
  }

  if (attachable && svc.tty !== true && svc.stdin_open !== true) {
    out.push({
      id: "missing-tty",
      severity: "info",
      path: base,
      message: "Terminals work best with tty: true and stdin_open: true.",
    });
  }

  return attachable;
}

export interface LintOptions {
  /** config.yml `primary`, checked against the attachable services. */
  primaryService?: string;
}

export function lintCompose(
  doc: unknown,
  opts: LintOptions = {},
): LintFinding[] {
  const out: LintFinding[] = [];

  if (!isDict(doc)) {
    return [
      {
        id: "invalid-compose",
        severity: "error",
        path: "",
        message: "The compose file is not a mapping.",
      },
    ];
  }

  const services = doc.services;
  if (!isDict(services) || Object.keys(services).length === 0) {
    // getSessionInfo returns null for this, so the launch fails with no
    // containers and a message the learner cannot act on.
    out.push({
      id: "no-services",
      severity: "error",
      path: "services",
      message:
        "A tutorial needs at least one service. Without one it cannot start.",
    });
    return out;
  }

  const attachable: string[] = [];
  for (const [name, svc] of Object.entries(services)) {
    if (lintService(name, svc, out)) attachable.push(name);
  }

  if (attachable.length === 0) {
    out.push({
      id: "no-attachable-service",
      severity: "error",
      path: "services",
      message:
        'Every service sets demoer.exec: "false", so the tutorial has no terminal and cannot start.',
    });
  } else if (opts.primaryService && !attachable.includes(opts.primaryService)) {
    out.push({
      id: "primary-not-attachable",
      severity: "warning",
      path: "services",
      message: `The default terminal is set to "${opts.primaryService}", which is not a service learners can attach to. "${attachable[0]}" will be used instead.`,
    });
  }

  return out;
}

export function hasBlockingErrors(findings: LintFinding[]): boolean {
  return findings.some((f) => f.severity === "error");
}
