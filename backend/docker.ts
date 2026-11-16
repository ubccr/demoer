import Docker from "dockerode";
import { Duplex, Transform } from "node:stream";
import * as compose from "docker-compose";
import { dockerLog as log } from "./debug.js";
import type { ExecHandle, SessionHealth } from "./types.js";

export type { ExecHandle };

export const docker = new Docker();

/**
 * Creates a Transform stream that strips Docker multiplexed stream headers.
 * Docker multiplexed format: [type(1) + padding(3) + length(4)] + payload
 */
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

  // If Docker returns a multiplexed stream, strip the 8-byte frame headers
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

// A demoer session runs as the compose project `demoer-<session uuid>`. Match
// that shape exactly: a bare `demoer-` prefix also matches unrelated projects
// such as a deployment of demoer itself from a directory named `demoer-prod`,
// and the startup reaper removes every matching project it has no record of —
// containers, networks and volumes.
const SESSION_PROJECT_RE =
  /^demoer-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

// The session id of a compose project name, or null when the project is not a
// demoer session.
export function sessionIdFromProject(project: string | undefined | null): string | null {
  return project ? (SESSION_PROJECT_RE.exec(project)?.[1] ?? null) : null;
}

// Identify a container by the compose labels demoer sets. Returns null for
// containers that aren't part of a demoer session, so callers can reject
// exec/log requests for arbitrary host containers.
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

// Non-multiplexed containers (TTY) return raw log bytes; everything else is
// framed with an 8-byte header per chunk ([stream(1) pad(3) length(4)]).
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

// Fetch the last `tail` lines of a container's combined stdout/stderr.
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

/**
 * Get the host-mapped port for a container's internal port.
 * Requires the compose service to publish ports (e.g. `ports: ["0:80"]`).
 * Returns the host port number, or null if not published.
 */
export async function getContainerHostPort(
  containerId: string,
  containerPort: number,
): Promise<number | null> {
  const container = docker.getContainer(containerId);
  const info = await container.inspect();
  const ports = info.NetworkSettings?.Ports;
  if (!ports) return null;

  // Look for the port binding (Docker uses "80/tcp" format)
  const bindings = ports[`${containerPort}/tcp`];
  if (!bindings || bindings.length === 0) return null;

  const hostPort = parseInt(bindings[0]?.HostPort ?? "", 10);
  return Number.isFinite(hostPort) ? hostPort : null;
}

/**
 * Get all published (host-mapped) ports for a container.
 * Returns an array of container port numbers that have host bindings.
 */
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

// --- Docker Compose lifecycle ---

// docker-compose errors carry an exitCode alongside the Error shape; pull out
// the loggable parts without asserting the whole object.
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

  // `docker compose up` streams pull/extract/create progress to stdout/stderr.
  // Buffer chunks and split on CR or LF (compose uses \r to update progress in
  // place even off a TTY), logging each line and forwarding it to onLine.
  let buf = "";
  const consume = (final: boolean, source: "stdout" | "stderr") => {
    const parts = buf.split(/[\r\n]+/);
    // Keep the trailing partial line buffered until the final flush.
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

// All demoer session IDs that currently have containers in Docker (running,
// paused, or exited). Used at startup to reconcile DB rows against reality.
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

/**
 * Per-service Docker state for one session, for the health indicator and for
 * the terminal's refusal to attach to a container that is not running.
 *
 * One `listContainers` call rather than an inspect per service: this is polled
 * while a tutorial page is open, by every learner at once. `State` and `Status`
 * from the list are enough — `Status` already carries the exit code, which is
 * the part an author needs when their entrypoint dies on a missing capability.
 */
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

/**
 * Roll the per-container states up into the one word the learner sees.
 *
 * "restarting" counts as not running: a container in a crash loop comes back
 * every few seconds, and calling that healthy is how the current UI hides a
 * broken entrypoint.
 */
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

/** Whether one container can be exec'd into right now. */
export async function isContainerRunning(id: string): Promise<boolean> {
  try {
    const st = await getContainerState(id);
    return st.running && !st.paused;
  } catch {
    // Gone from Docker entirely. Not running, and not a transient failure.
    return false;
  }
}

// --- Suspend / resume lifecycle (pause/unpause, stop/start) ---
//
// These act on a session's containers in place — they never remove containers
// or volumes. Each per-container call is guarded because Docker throws when the
// container isn't in the expected state (e.g. pausing an already-paused one).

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
      // Warn, not debug: a failed start (typically a host-port conflict with
      // another session) leaves the session looking healthy while its ports
      // resolve elsewhere. Callers verify with getSessionDockerStatus, and this
      // is the only record of *why*.
      log.warn({ err, sessionId, service }, `${what} failed for container`);
    }
  }
}

// Pause every running (non-paused) container in the session.
export async function pauseSessionContainers(sessionId: string): Promise<void> {
  log.info({ sessionId }, "pauseSessionContainers");
  await forEachSessionContainer(sessionId, "pause", async (id, state) => {
    if (state.running && !state.paused) await docker.getContainer(id).pause();
  });
}

// Unpause every paused container in the session.
export async function unpauseSessionContainers(sessionId: string): Promise<void> {
  log.info({ sessionId }, "unpauseSessionContainers");
  await forEachSessionContainer(sessionId, "unpause", async (id, state) => {
    if (state.paused) await docker.getContainer(id).unpause();
  });
}

// Force-stop every running/paused container (docker stop). Containers and
// volumes are kept on disk; this frees CPU/RAM. A paused container is unpaused
// first so the stop signal can be delivered.
export async function stopSessionContainers(sessionId: string): Promise<void> {
  log.info({ sessionId }, "stopSessionContainers");
  await forEachSessionContainer(sessionId, "stop", async (id, state) => {
    if (!state.running && !state.paused) return;
    if (state.paused) await docker.getContainer(id).unpause().catch(() => { /* best-effort */ });
    await docker.getContainer(id).stop();
  });
}

// Start every exited container in the session (docker start).
export async function startSessionContainers(sessionId: string): Promise<void> {
  log.info({ sessionId }, "startSessionContainers");
  await forEachSessionContainer(sessionId, "start", async (id, state) => {
    if (!state.running) await docker.getContainer(id).start();
  });
}

// Aggregate Docker state for a session, used to reconcile DB status on boot.
// Priority: any container running (not paused) ⇒ running; else any paused ⇒
// suspended; else (all exited/created) ⇒ stopped; no containers ⇒ empty.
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

// Cleanup orphaned demoer compose projects on startup
// Best-effort removal: a failure here usually just means the resource was
// already stopped/removed, so it's logged at debug and swallowed. Returns
// whether the call succeeded so callers can gate their success log.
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

// Hard-remove a single demoer session's containers/networks/volumes by compose
// project label. Used to reap orphans (Docker projects with no DB row) without
// needing the compose file path that composeDown requires.
export async function removeDemoerProject(sessionId: string): Promise<void> {
  const project = `demoer-${sessionId}`;
  await removeProjectContainers(project);
  await removeProjectNetworks(project);
  await removeProjectVolumes(project);
}
