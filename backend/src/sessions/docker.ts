import Docker from "dockerode";
import { Duplex, Transform } from "node:stream";
import * as compose from "docker-compose";
import { dockerLog as log } from "../debug.js";
import type { ExecHandle, SessionHealth } from "../types.js";

export type { ExecHandle };

export const docker = new Docker();

/** Docker's multiplexed stream prefixes each payload with an 8-byte header: type(1), padding(3), length(4). */
function createDemuxTransform(): Transform {
  let buffer = Buffer.alloc(0);
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 8) {
        const payloadLen = buffer.readUInt32BE(4);
        if (buffer.length < 8 + payloadLen) break;
        this.push(buffer.subarray(8, 8 + payloadLen));
        buffer = buffer.subarray(8 + payloadLen);
      }
      callback();
    },
  });
}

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

  const execId = exec.id;

  const stream = await exec.start({ hijack: true, stdin: true, Tty: true });
  const rawSocket = stream as unknown as Duplex;

  const isMultiplexed =
    (stream as unknown as { headers?: Record<string, string> }).headers?.["content-type"] === "application/vnd.docker.multiplexed-stream";

  let socket: Duplex;
  if (isMultiplexed) {
    const demux = createDemuxTransform();
    rawSocket.pipe(demux);
    socket = new Duplex({
      read() {},
      write(chunk, encoding, callback) {
        rawSocket.write(chunk, encoding, callback);
      },
      final(callback) {
        rawSocket.end(callback);
      },
    });
    demux.on("data", (chunk: Buffer) => socket.push(chunk));
    demux.on("end", () => socket.push(null));
    rawSocket.on("error", (err) => socket.destroy(err));
  } else {
    socket = rawSocket;
  }

  return { execId, socket };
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

export async function getContainerPublishedPorts(
  containerId: string,
): Promise<number[]> {
  const container = docker.getContainer(containerId);
  const info = await container.inspect();
  const ports = info.NetworkSettings?.Ports;
  if (!ports) return [];

  const result: number[] = [];
  for (const [key, bindings] of Object.entries(ports)) {
    if (!bindings || bindings.length === 0) continue;
    // key format: "80/tcp"
    const containerPort = parseInt(key, 10);
    if (Number.isFinite(containerPort)) result.push(containerPort);
  }
  return result;
}

function composeErrorContext(err: unknown): { message?: string; exitCode?: number } {
  return {
    message: err instanceof Error ? err.message : undefined,
    exitCode: (err as { exitCode?: number } | null)?.exitCode,
  };
}

export async function composeUp(
  sessionId: string,
  composePath: string,
  slug: string,
  onLine?: (line: string, source: "stdout" | "stderr") => void,
): Promise<void> {
  log.info({ sessionId, composePath }, "composeUp starting")

  // Split on CR as well as LF: compose rewrites progress lines with \r even without a TTY.
  let buf = "";
  const consume = (final: boolean, source: "stdout" | "stderr") => {
    const parts = buf.split(/[\r\n]+/);
    buf = final ? "" : (parts.pop() ?? "");
    for (const part of parts) {
      const line = part.trim();
      if (!line) continue;
      log.debug({ sessionId, source, line }, "compose");
      onLine?.(line, source);
    }
  };

  try {
    const result = await compose.upAll({
      cwd: composePath,
      composeOptions: ["--project-name", `demoer-${sessionId}`],
      commandOptions: ["-d"],
      callback: (chunk: Buffer, source) => {
        buf += chunk.toString();
        consume(false, source ?? "stdout");
      },
      env: { ...process.env, DEMOER_SLUG: slug },
    });
    consume(true, "stdout");
    log.info({ sessionId, exitCode: result.exitCode }, "composeUp completed")
  } catch (err: unknown) {
    consume(true, "stdout");
    log.error({ sessionId, err, ...composeErrorContext(err) }, "composeUp FAILED")
    throw err
  }
}

export async function composeDown(
  sessionId: string,
  composePath: string,
  slug: string,
): Promise<void> {
  log.info({ sessionId, composePath }, "composeDown starting")
  try {
    const result = await compose.down({
      cwd: composePath,
      composeOptions: ["--project-name", `demoer-${sessionId}`],
      commandOptions: ["--volumes"],
      log: false,
      env: { ...process.env, DEMOER_SLUG: slug },
    });
    log.info({ sessionId, exitCode: result.exitCode, out: result.out, err: result.err }, "composeDown completed")
  } catch (err: unknown) {
    log.error({ sessionId, err, ...composeErrorContext(err) }, "composeDown FAILED")
    throw err
  }
}

export async function getSessionContainers(
  sessionId: string,
): Promise<Map<string, string>> {
  const projectName = `demoer-${sessionId}`;
  log.debug({ projectName }, "getSessionContainers")
  const containers = await docker.listContainers({
    all: true,
    filters: { label: [`com.docker.compose.project=${projectName}`] },
  });
  log.debug({
    count: containers.length,
    containers: containers.map(container => ({
      id: container.Id?.slice(0, 12),
      names: container.Names,
      state: container.State,
      status: container.Status,
      service: container.Labels?.["com.docker.compose.service"],
    })),
  }, "containerList returned")

  const result = new Map<string, string>();
  for (const container of containers) {
    const service = container.Labels?.["com.docker.compose.service"];
    if (service && container.Id) result.set(service, container.Id);
  }

  log.debug({ data: result }, "getSessionContainers result")
  return result;
}

// Includes paused and exited containers.
export async function listDemoerSessionIds(): Promise<Set<string>> {
  const containers = await docker.listContainers({
    all: true,
    filters: { label: ["com.docker.compose.project"] },
  });
  const ids = new Set<string>();
  for (const container of containers) {
    const id = sessionIdFromProject(container.Labels?.["com.docker.compose.project"]);
    if (id) ids.add(id);
  }
  return ids;
}

/** One `listContainers` call, not an inspect per service: every open tutorial page polls this. */
export interface SessionContainerState {
  service: string;
  id: string;
  /** Docker's state: running, exited, created, restarting, paused, dead. */
  state: string;
  /** Docker's human summary, e.g. "Exited (1) 2 minutes ago". */
  status: string;
}

export async function getSessionContainerStates(
  sessionId: string,
): Promise<SessionContainerState[]> {
  const projectName = `demoer-${sessionId}`;
  const containers = await docker.listContainers({
    all: true,
    filters: { label: [`com.docker.compose.project=${projectName}`] },
  });
  const out: SessionContainerState[] = [];
  for (const container of containers) {
    const service = container.Labels?.["com.docker.compose.service"];
    if (!service || !container.Id) continue;
    out.push({
      service,
      id: container.Id,
      state: container.State ?? "unknown",
      status: container.Status ?? "",
    });
  }
  out.sort((a, b) => a.service.localeCompare(b.service));
  return out;
}

/** "restarting" counts as not running: a crash-looping container would otherwise look healthy. */
export function summariseHealth(
  containers: SessionContainerState[],
): SessionHealth {
  if (containers.length === 0) return "unknown";
  const running = containers.filter((c) => c.state === "running");
  if (running.length === containers.length) return "healthy";
  if (running.length > 0) return "degraded";
  // Nothing running. A paused session is suspended, not broken.
  return containers.some((c) => c.state === "paused") ? "suspended" : "down";
}

export async function isContainerRunning(id: string): Promise<boolean> {
  try {
    const st = await getContainerState(id);
    return st.running && !st.paused;
  } catch {
    // Gone from Docker entirely. Not running, and not a transient failure.
    return false;
  }
}

// Each per-container call is guarded: Docker throws when the container is not in the expected state, such as pausing a paused one.

type ContainerState = { paused: boolean; running: boolean; status: string };

async function getContainerState(id: string): Promise<ContainerState> {
  const info = await docker.getContainer(id).inspect();
  const s = info.State;
  return {
    paused: s?.Paused === true,
    running: s?.Running === true,
    status: s?.Status ?? "",
  };
}

async function forEachSessionContainer(
  sessionId: string,
  what: string,
  fn: (id: string, state: ContainerState) => Promise<void>,
): Promise<void> {
  const containers = await getSessionContainers(sessionId);
  for (const [service, id] of containers) {
    try {
      const state = await getContainerState(id);
      await fn(id, state);
    } catch (err) {
      // Warn, not debug: a failed start (usually a host-port conflict) leaves the session looking healthy, and this is the only record of why.
      log.warn({ err, sessionId, service }, `${what} failed for container`);
    }
  }
}

export async function pauseSessionContainers(sessionId: string): Promise<void> {
  log.info({ sessionId }, "pauseSessionContainers");
  await forEachSessionContainer(sessionId, "pause", async (id, state) => {
    if (state.running && !state.paused) await docker.getContainer(id).pause();
  });
}

export async function unpauseSessionContainers(sessionId: string): Promise<void> {
  log.info({ sessionId }, "unpauseSessionContainers");
  await forEachSessionContainer(sessionId, "unpause", async (id, state) => {
    if (state.paused) await docker.getContainer(id).unpause();
  });
}

// A paused container is unpaused first, or the stop signal is never delivered.
export async function stopSessionContainers(sessionId: string): Promise<void> {
  log.info({ sessionId }, "stopSessionContainers");
  await forEachSessionContainer(sessionId, "stop", async (id, state) => {
    if (!state.running && !state.paused) return;
    if (state.paused) await docker.getContainer(id).unpause().catch(() => { /* best-effort */ });
    await docker.getContainer(id).stop();
  });
}

export async function startSessionContainers(sessionId: string): Promise<void> {
  log.info({ sessionId }, "startSessionContainers");
  await forEachSessionContainer(sessionId, "start", async (id, state) => {
    if (!state.running) await docker.getContainer(id).start();
  });
}

// Any container running ⇒ running; else any paused ⇒ suspended; else stopped; no containers ⇒ empty.
export async function getSessionDockerStatus(
  sessionId: string,
): Promise<"running" | "suspended" | "stopped" | "empty"> {
  const containers = await getSessionContainers(sessionId);
  if (containers.size === 0) return "empty";
  let anyRunning = false;
  let anyPaused = false;
  for (const [, id] of containers) {
    try {
      const st = await getContainerState(id);
      if (st.paused) anyPaused = true;
      else if (st.running) anyRunning = true;
    } catch {
      /* treat unreadable as stopped */
    }
  }
  if (anyRunning) return "running";
  if (anyPaused) return "suspended";
  return "stopped";
}

// Failure usually means the resource is already gone, so it is logged at debug and swallowed.
async function tryRemove(what: string, fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (err: unknown) {
    log.debug({ err }, `cleanup: ${what} failed (expected if already stopped)`);
    return false;
  }
}

async function removeProjectContainers(project: string): Promise<void> {
  const containers = await docker.listContainers({
    all: true,
    filters: { label: [`com.docker.compose.project=${project}`] },
  });
  for (const container of containers) {
    if (!container.Id) continue;
    const dockerContainer = docker.getContainer(container.Id);
    await tryRemove("container kill", () => dockerContainer.kill());
    await tryRemove("container remove", () => dockerContainer.remove({ force: true }));
    log.info({ name: container.Names?.[0] ?? container.Id.slice(0, 12) }, "removed container");
  }
}

async function removeProjectNetworks(project: string): Promise<void> {
  const networks = await docker.listNetworks({
    filters: { label: [`com.docker.compose.project=${project}`] },
  });
  for (const network of networks) {
    const id = network.Id;
    if (!id) continue;
    const name = network.Name ?? id.slice(0, 12);
    if (await tryRemove("network remove", () => docker.getNetwork(id).remove())) {
      log.info({ name }, "removed network");
    }
  }
}

async function removeProjectVolumes(project: string): Promise<void> {
  const volResult = await docker.listVolumes({
    filters: { label: [`com.docker.compose.project=${project}`] },
  });
  for (const volume of volResult.Volumes ?? []) {
    const name = volume.Name;
    if (!name) continue;
    if (await tryRemove("volume remove", () => docker.getVolume(name).remove({ force: true }))) {
      log.info({ name }, "removed volume");
    }
  }
}

// Removes by compose project label, so it works without the compose file path that composeDown needs.
export async function removeDemoerProject(sessionId: string): Promise<void> {
  const project = `demoer-${sessionId}`;
  await removeProjectContainers(project);
  await removeProjectNetworks(project);
  await removeProjectVolumes(project);
}
