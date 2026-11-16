import Docker from "dockerode";
import type { Duplex } from "node:stream";
import * as compose from "docker-compose";
import { dockerLog as log } from "../debug.js";
import type { ExecHandle, SessionHealth } from "../types.js";

export type { ExecHandle };

export const docker = new Docker();

export async function execSession(
  containerId: string,
  shell: string,
  user = "",
  workdir = "",
): Promise<ExecHandle> {
  log.debug(
    { containerId: containerId.slice(0, 12), shell, user: user || "(default)", workdir: workdir || "(default)" },
    "execSession",
  )
  const container = docker.getContainer(containerId);
  const exec = await container.exec({
    Cmd: [shell],
    // Empty string => let Docker use the image's default user (matches `docker exec`).
    ...(user ? { User: user } : {}),
    // Empty string => let Docker use the image's default workdir (matches `docker exec`).
    ...(workdir ? { WorkingDir: workdir } : {}),
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: true,
  });

  // A TTY exec is a raw stream: Docker multiplexes stdout and stderr only without a TTY.
  const stream = await exec.start({ hijack: true, stdin: true, Tty: true });
  return { execId: exec.id, socket: stream as unknown as Duplex };
}

export async function resizeExec(
  execId: string,
  cols: number,
  rows: number,
): Promise<void> {
  const exec = docker.getExec(execId);
  await exec.resize({ h: rows, w: cols });
}

// Match `demoer-<uuid>` exactly: the startup reaper removes every matching project it has no record of, volumes included.
const SESSION_PROJECT_RE =
  /^demoer-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function sessionIdFromProject(project: string | undefined | null): string | null {
  return project ? (SESSION_PROJECT_RE.exec(project)?.[1] ?? null) : null;
}

// Returns null for containers outside a demoer session, so callers can refuse exec and log requests for other host containers.
export async function getDemoerContainerInfo(
  containerId: string,
): Promise<{ project: string; service: string; name: string } | null> {
  try {
    const info = await docker.getContainer(containerId).inspect();
    const project = info.Config?.Labels?.["com.docker.compose.project"];
    if (!project || !sessionIdFromProject(project)) return null;
    return {
      project,
      service: info.Config?.Labels?.["com.docker.compose.service"] ?? "",
      name: (info.Name ?? "").replace(/^\//, ""),
    };
  } catch {
    return null;
  }
}

// TTY containers return raw log bytes; others frame each chunk with an 8-byte header.
function demuxLogBuffer(buf: Buffer): string {
  const parts: Buffer[] = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i + 4);
    const start = i + 8;
    const end = start + len;
    if (end > buf.length) break;
    parts.push(buf.subarray(start, end));
    i = end;
  }
  return Buffer.concat(parts).toString("utf8");
}

export async function getContainerLogs(
  containerId: string,
  tail = 500,
): Promise<string> {
  const container = docker.getContainer(containerId);
  const info = await container.inspect();
  const raw = (await container.logs({
    stdout: true,
    stderr: true,
    tail,
    timestamps: false,
    follow: false,
  })) as unknown as Buffer;
  return info.Config?.Tty ? raw.toString("utf8") : demuxLogBuffer(raw);
}

/** Returns null when the port is not published. */
export async function getContainerHostPort(
  containerId: string,
  containerPort: number,
): Promise<number | null> {
  const container = docker.getContainer(containerId);
  const info = await container.inspect();
  const ports = info.NetworkSettings?.Ports;
  if (!ports) return null;

  const bindings = ports[`${containerPort}/tcp`];
  if (!bindings || bindings.length === 0) return null;

  const hostPort = parseInt(bindings[0]?.HostPort ?? "", 10);
  return Number.isFinite(hostPort) ? hostPort : null;
}

function composeErrorContext(err: unknown): { message?: string; exitCode?: number } {
  return {
    message: err instanceof Error ? err.message : undefined,
    exitCode: (err as { exitCode?: number } | null)?.exitCode,
  };
}

const PROJECT_LABEL = "com.docker.compose.project";
const SERVICE_LABEL = "com.docker.compose.service";

const projectName = (sessionId: string): string => `demoer-${sessionId}`;

// Every lifecycle command names the project only: compose finds its containers, networks and volumes by label, so none of them needs the compose file.
const projectOptions = (sessionId: string) => ({
  composeOptions: ["--project-name", projectName(sessionId)],
  log: false,
});

/** `text` is piped to `docker compose -f -`; `dir` is the working directory, so a relative build context and `.env` resolve there. */
export interface ComposeSource {
  dir: string;
  text: string;
}

export async function composeUp(
  sessionId: string,
  source: ComposeSource,
  slug: string,
  onLine?: (line: string) => void,
): Promise<void> {
  log.info({ sessionId, dir: source.dir }, "composeUp starting")

  // Split on CR as well as LF: compose rewrites progress lines with \r even without a TTY.
  let buf = "";
  const consume = (final: boolean) => {
    const parts = buf.split(/[\r\n]+/);
    buf = final ? "" : (parts.pop() ?? "");
    for (const part of parts) {
      const line = part.trim();
      if (!line) continue;
      log.debug({ sessionId, line }, "compose");
      onLine?.(line);
    }
  };

  try {
    const result = await compose.upAll({
      ...projectOptions(sessionId),
      cwd: source.dir,
      configAsString: source.text,
      commandOptions: ["-d"],
      callback: (chunk: Buffer) => {
        buf += chunk.toString();
        consume(false);
      },
      env: { ...process.env, DEMOER_SLUG: slug },
    });
    consume(true);
    log.info({ sessionId, exitCode: result.exitCode }, "composeUp completed")
  } catch (err: unknown) {
    consume(true);
    log.error({ sessionId, err, ...composeErrorContext(err) }, "composeUp FAILED")
    throw err
  }
}

/** The model compose would start: variables interpolated, `extends` and `include` merged, every short form expanded. `--no-env-resolution` because a missing `env_file` must not hide the rest of the file. The directory need not exist yet. */
export async function composeConfig(source: ComposeSource, slug: string): Promise<unknown> {
  try {
    const result = await compose.execCompose("config", ["--format", "json", "--no-env-resolution"], {
      composeOptions: ["--project-directory", source.dir],
      configAsString: source.text,
      log: false,
      env: { ...process.env, DEMOER_SLUG: slug },
    });
    return JSON.parse(result.out);
  } catch (err: unknown) {
    if (err instanceof Error) throw err;
    throw new Error(String((err as { err?: string } | null)?.err ?? "docker compose config failed").trim());
  }
}

async function composeCommand(sessionId: string, command: string, args: string[] = []): Promise<void> {
  log.info({ sessionId }, `compose ${command}`)
  try {
    await compose.execCompose(command, args, projectOptions(sessionId));
  } catch (err: unknown) {
    log.error({ sessionId, err, ...composeErrorContext(err) }, `compose ${command} FAILED`)
    throw err
  }
}

/** Removes the project's containers, networks and volumes. */
export const composeDown = (sessionId: string) => composeCommand(sessionId, "down", ["--volumes"]);
export const composePause = (sessionId: string) => composeCommand(sessionId, "pause");
export const composeUnpause = (sessionId: string) => composeCommand(sessionId, "unpause");
export const composeStart = (sessionId: string) => composeCommand(sessionId, "start");

// Unpaused first: a paused container cannot receive the stop signal.
export async function composeStop(sessionId: string): Promise<void> {
  await composeCommand(sessionId, "unpause").catch(() => { /* nothing was paused */ });
  await composeCommand(sessionId, "stop");
}

export interface SessionContainer {
  service: string;
  id: string;
  /** Docker's state: running, exited, created, restarting, paused, dead. */
  state: string;
  /** Docker's human summary, e.g. "Exited (1) 2 minutes ago". */
  status: string;
  /** As Docker normalised them, so the map and list forms of compose `labels:` both arrive here. */
  labels: Record<string, string>;
  /** Container-side TCP ports that have a host binding. */
  publishedPorts: number[];
}

/** One `listContainers` call and no inspect: every open tutorial page polls this. Includes paused and exited containers. */
export async function listSessionContainers(sessionId: string): Promise<SessionContainer[]> {
  const containers = await docker.listContainers({
    all: true,
    filters: { label: [`${PROJECT_LABEL}=${projectName(sessionId)}`] },
  });
  const out: SessionContainer[] = [];
  for (const container of containers) {
    const service = container.Labels?.[SERVICE_LABEL];
    if (!service || !container.Id) continue;
    const published = new Set<number>();
    for (const port of container.Ports ?? []) {
      if (port.Type === "tcp" && port.PublicPort) published.add(port.PrivatePort);
    }
    out.push({
      service,
      id: container.Id,
      state: container.State ?? "unknown",
      status: container.Status ?? "",
      labels: container.Labels ?? {},
      publishedPorts: [...published],
    });
  }
  out.sort((a, b) => a.service.localeCompare(b.service));
  return out;
}

export async function listDemoerSessionIds(): Promise<Set<string>> {
  const containers = await docker.listContainers({
    all: true,
    filters: { label: [PROJECT_LABEL] },
  });
  const ids = new Set<string>();
  for (const container of containers) {
    const id = sessionIdFromProject(container.Labels?.[PROJECT_LABEL]);
    if (id) ids.add(id);
  }
  return ids;
}

export type ProjectState = "running" | "suspended" | "stopped" | "empty";

/** Any container running means running; otherwise any paused means suspended. */
export function projectState(containers: { state: string }[]): ProjectState {
  if (containers.length === 0) return "empty";
  if (containers.some((c) => c.state === "running")) return "running";
  if (containers.some((c) => c.state === "paused")) return "suspended";
  return "stopped";
}

/** Finer than projectState, for the learner's indicator. "restarting" counts as not running: a crash-looping container would otherwise look healthy. */
export function summariseHealth(containers: { state: string }[]): SessionHealth {
  if (containers.length === 0) return "unknown";
  const running = containers.filter((c) => c.state === "running").length;
  if (running === containers.length) return "healthy";
  if (running > 0) return "degraded";
  return projectState(containers) === "suspended" ? "suspended" : "down";
}

export async function isContainerRunning(id: string): Promise<boolean> {
  try {
    const { State } = await docker.getContainer(id).inspect();
    return State?.Running === true && State.Paused !== true;
  } catch {
    // Gone from Docker entirely. Not running, and not a transient failure.
    return false;
  }
}
