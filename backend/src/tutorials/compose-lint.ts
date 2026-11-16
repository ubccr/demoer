import path from "path"
import type { LintFinding } from "../../../shared/types.js"
import { composeConfig } from "../sessions/docker.js"
import { parseYamlSafely, tutorialDir } from "./tutorials.js"

export type { LintFinding }

type Dict = Record<string, unknown>

function isDict(v: unknown): v is Dict {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

function str(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : ""
}

const HOST_NAMESPACE_KEYS = ["network_mode", "pid", "ipc", "uts", "cgroup", "userns_mode"] as const

/** The four default capabilities that reach beyond the container: NET_RAW (spoof ARP or DNS on the shared bridge), MKNOD (device nodes), SETFCAP (plant a privileged binary on a shared mount), FSETID (keep setuid bits). No image needs them to start. */
const MUST_DROP_CAPS = ["NET_RAW", "MKNOD", "SETFCAP", "FSETID"] as const

const DEMOER_LABELS = new Set(["demoer.exec", "demoer.shell", "demoer.user", "demoer.workdir"])

function isOutside(projectDir: string, target: string): boolean {
  const rel = path.relative(projectDir, target)
  return rel.startsWith("..") || path.isAbsolute(rel)
}

/** Safe only when it binds loopback and lets Docker pick the host port. Host port `0` also asks Docker to choose, so it is not fixed. */
function lintPort(port: Dict, at: string, out: LintFinding[]): void {
  const hostIp = str(port.host_ip)
  const published = str(port.published)
  const fix = `Use "127.0.0.1::${str(port.target)}".`

  if (hostIp !== "127.0.0.1") {
    out.push({
      id: "port-not-loopback",
      severity: "error",
      path: at,
      message: `This port binds ${hostIp || "every interface"}, so it is reachable without the demoer proxy. ${fix}`,
      doc: "5",
    })
  }
  if (published !== "" && published !== "0") {
    out.push({
      id: "fixed-host-port",
      severity: "error",
      path: at,
      message: `Host port ${published} is fixed, so only one session can run this tutorial. ${fix}`,
      doc: "7",
    })
  }
}

function lintHostPath(source: string, what: string, at: string, projectDir: string, out: LintFinding[]): boolean {
  if (!isOutside(projectDir, source)) return false
  out.push({
    id: "host-path-mount",
    severity: "error",
    path: at,
    message: `${what} ${source} is outside the tutorial directory, so the learner reads or writes host files.`,
    doc: "3",
  })
  return true
}

function lintVolume(volume: Dict, at: string, projectDir: string, out: LintFinding[]): void {
  if (volume.type !== "bind") return
  const source = str(volume.source)

  if (source.includes("docker.sock")) {
    out.push({
      id: "docker-sock-mount",
      severity: "error",
      path: at,
      message: "Mounting the Docker socket gives the learner control of the daemon, and through it the host.",
      doc: "3",
    })
    return
  }
  if (lintHostPath(source, "The mount", at, projectDir, out)) return

  if (volume.read_only !== true) {
    out.push({
      id: "writable-bind-mount",
      severity: "warning",
      path: at,
      message: `./${path.relative(projectDir, source)} is mounted writable and is shared by every session of this tutorial. Add :ro unless learners must write to it.`,
      doc: "6",
    })
  }
}

/** Returns whether learners get a terminal on the service. */
function lintService(name: string, svc: Dict, projectDir: string, out: LintFinding[]): boolean {
  const base = `services.${name}`

  if (svc.privileged === true) {
    out.push({
      id: "privileged",
      severity: "error",
      path: `${base}.privileged`,
      message: "A privileged container has every capability and every device. The learner takes the host.",
      doc: "3",
    })
  }

  for (const key of HOST_NAMESPACE_KEYS) {
    if (svc[key] === "host") {
      out.push({
        id: "host-namespace",
        severity: "error",
        path: `${base}.${key}`,
        message:
          key === "network_mode"
            ? "network_mode: host reaches every service on the host, including ports bound to loopback."
            : `${key}: host shares that host namespace with the learner.`,
        doc: "3",
      })
    }
  }

  if (asArray(svc.cap_add).some((c) => str(c).toUpperCase() === "ALL")) {
    out.push({
      id: "cap-add-all",
      severity: "error",
      path: `${base}.cap_add`,
      message: "cap_add: ALL is equivalent to privileged.",
      doc: "3",
    })
  }

  if (asArray(svc.devices).length > 0) {
    out.push({
      id: "host-device",
      severity: "error",
      path: `${base}.devices`,
      message: "A host device gives the learner direct access to host hardware, such as a disk.",
      doc: "3",
    })
  }

  if (svc.container_name !== undefined) {
    out.push({
      id: "container-name",
      severity: "error",
      path: `${base}.container_name`,
      message:
        "A container name must be unique on the host, so only one session of this tutorial could run at a time.",
      doc: "7",
    })
  }

  if (isDict(svc.build)) {
    lintHostPath(str(svc.build.context), "The build context", `${base}.build.context`, projectDir, out)
  }

  asArray(svc.ports).forEach((p, i) => isDict(p) && lintPort(p, `${base}.ports[${i}]`, out))
  asArray(svc.volumes).forEach((v, i) => isDict(v) && lintVolume(v, `${base}.volumes[${i}]`, projectDir, out))

  // Compose accepts either the short keys or deploy.resources.
  const deployLimits =
    isDict(svc.deploy) && isDict(svc.deploy.resources) && isDict(svc.deploy.resources.limits)
      ? svc.deploy.resources.limits
      : {}
  if (svc.mem_limit === undefined && deployLimits.memory === undefined) {
    out.push({
      id: "missing-mem-limit",
      severity: "warning",
      path: base,
      message: "No memory limit, so this container can exhaust the host's RAM for everyone.",
      doc: "2",
    })
  }
  if (svc.cpus === undefined && deployLimits.cpus === undefined) {
    out.push({
      id: "missing-cpus",
      severity: "warning",
      path: base,
      message: "No CPU limit, so this container can starve every other session.",
      doc: "2",
    })
  }
  if (svc.pids_limit === undefined && deployLimits.pids === undefined) {
    out.push({
      id: "missing-pids-limit",
      severity: "warning",
      path: base,
      message: "No process limit, so a fork bomb in this container takes down the host.",
      doc: "2",
    })
  }

  const capDrop = asArray(svc.cap_drop).map((c) => str(c).toUpperCase())
  if (!capDrop.includes("ALL")) {
    // `cap_drop: [ALL]` also satisfies this rule, but the rule names only the four in MUST_DROP_CAPS so authors need not rediscover which capabilities their image needs.
    const missing = MUST_DROP_CAPS.filter((cap) => !capDrop.includes(cap))
    if (missing.length > 0) {
      out.push({
        id: "missing-cap-drop",
        severity: "warning",
        path: base,
        message: `Docker gives every container ${missing.join(", ")}. Add cap_drop: [${missing.join(", ")}].`,
        doc: "3",
      })
    }
  }

  const securityOpt = asArray(svc.security_opt).map((s) => str(s).replace(/\s/g, "").toLowerCase())
  const unconfined = securityOpt.find((s) => /^(seccomp|apparmor)[=:]unconfined$/.test(s))
  if (unconfined) {
    out.push({
      id: "unconfined",
      severity: "error",
      path: `${base}.security_opt`,
      message: `${unconfined} removes a filter that Docker puts between the container and the host kernel.`,
      doc: "3",
    })
  }
  if (!securityOpt.includes("no-new-privileges:true")) {
    out.push({
      id: "missing-no-new-privileges",
      severity: "warning",
      path: base,
      message: 'Add security_opt: ["no-new-privileges:true"] so setuid binaries cannot raise privilege.',
      doc: "3",
    })
  }

  const image = str(svc.image)
  if (image) {
    const tag = image.split("/").pop()?.split(":")[1]
    if (!tag || tag === "latest") {
      out.push({
        id: "unpinned-image",
        severity: "warning",
        path: `${base}.image`,
        message: `${image} is not pinned to a version, so the tutorial can change without warning.`,
        doc: "6",
      })
    }
  }

  let attachable = true
  for (const [key, raw] of Object.entries(isDict(svc.labels) ? svc.labels : {})) {
    if (!key.startsWith("demoer.")) continue
    if (!DEMOER_LABELS.has(key)) {
      out.push({
        id: "unknown-demoer-label",
        severity: "warning",
        path: `${base}.labels.${key}`,
        message: `${key} is not a demoer label and has no effect. Expected one of: ${[...DEMOER_LABELS].join(", ")}.`,
      })
      continue
    }
    if (key === "demoer.exec") {
      const value = str(raw)
      // Only "false" opts out at launch, so demoer.exec: "no" silently means attached.
      if (value.toLowerCase() === "false") attachable = false
      else if (value.toLowerCase() !== "true") {
        out.push({
          id: "bad-demoer-exec",
          severity: "warning",
          path: `${base}.labels.demoer.exec`,
          message: `demoer.exec must be "true" or "false". "${value}" is treated as true, so this service still gets a terminal.`,
        })
      }
    }
  }

  if (attachable && (svc.tty !== true || svc.stdin_open !== true)) {
    out.push({
      id: "missing-tty",
      severity: "info",
      path: base,
      message: "Terminals work best with tty: true and stdin_open: true.",
    })
  }

  return attachable
}

export interface LintOptions {
  /** Absolute path that relative mounts resolve against; anything outside it is a host path. */
  projectDir: string
  /** config.yml `primary`, checked against the attachable services. */
  primaryService?: string
  /** Service names in compose-file order, which decides the fallback terminal. Compose's own output is sorted by name. */
  serviceOrder?: string[]
}

/** Lints the model `docker compose config` prints, never the text an author typed: by then variables are interpolated, quoted booleans are booleans, and ports, volumes and labels are in their long forms. */
export function lintCompose(model: unknown, opts: LintOptions): LintFinding[] {
  const out: LintFinding[] = []
  const services = isDict(model) ? model.services : undefined

  if (!isDict(services) || Object.keys(services).length === 0) {
    return [
      {
        id: "no-services",
        severity: "error",
        path: "services",
        message: "A tutorial needs at least one service. Without one it cannot start.",
      },
    ]
  }

  const order = opts.serviceOrder ?? []
  const names = Object.keys(services).sort((a, b) => order.indexOf(a) - order.indexOf(b))
  const attachable: string[] = []
  for (const name of names) {
    const svc = services[name]
    if (isDict(svc) && lintService(name, svc, opts.projectDir, out)) attachable.push(name)
  }

  // A named volume can be a bind mount in disguise, and a secret or config copies a host file into the container.
  const top = model as Dict
  for (const [name, volume] of Object.entries(isDict(top.volumes) ? top.volumes : {})) {
    const device = isDict(volume) && isDict(volume.driver_opts) ? str(volume.driver_opts.device) : ""
    if (device.startsWith("/")) {
      out.push({
        id: "host-path-mount",
        severity: "error",
        path: `volumes.${name}`,
        message: `The volume ${name} is backed by the host path ${device}, so the learner reads or writes host files.`,
        doc: "3",
      })
    }
  }
  for (const kind of ["secrets", "configs"] as const) {
    for (const [name, entry] of Object.entries(isDict(top[kind]) ? (top[kind] as Dict) : {})) {
      const file = isDict(entry) ? str(entry.file) : ""
      if (file) lintHostPath(file, "The file", `${kind}.${name}`, opts.projectDir, out)
    }
  }

  if (attachable.length === 0) {
    out.push({
      id: "no-attachable-service",
      severity: "error",
      path: "services",
      message: 'Every service sets demoer.exec: "false", so the tutorial has no terminal and cannot start.',
    })
  } else if (opts.primaryService && !attachable.includes(opts.primaryService)) {
    out.push({
      id: "primary-not-attachable",
      severity: "warning",
      path: "services",
      message: `The default terminal is set to "${opts.primaryService}", which is not a service learners can attach to. "${attachable[0]}" will be used instead.`,
    })
  }

  return out
}

function documentError(id: string, message: string): LintFinding[] {
  return [{ id, severity: "error", path: "", message }]
}

/** Resolves the text the way a launch would, in the tutorial's container directory, and lints the result. */
export async function lintComposeText(slug: string, text: string, primaryService: string): Promise<LintFinding[]> {
  const projectDir = path.join(tutorialDir(slug), "container")
  const raw = parseYamlSafely<{ services?: unknown }>(text, { slug })
  if (raw === null && text.trim()) return documentError("invalid-yaml", "The compose file is not valid YAML.")

  const serviceOrder = isDict(raw?.services) ? Object.keys(raw.services) : []
  // A launch needs services in the file itself, so do not ask compose about a file that has none.
  if (serviceOrder.length === 0) return lintCompose(raw, { projectDir })

  let model: unknown
  try {
    model = await composeConfig({ dir: projectDir, text }, slug)
  } catch (err) {
    return documentError("invalid-compose", `Docker Compose rejects this file: ${(err as Error).message}`)
  }
  return lintCompose(model, { projectDir, primaryService, serviceOrder })
}
