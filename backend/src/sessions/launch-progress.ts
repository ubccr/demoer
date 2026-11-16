export type LaunchPhase =
  | "pulling"
  | "extracting"
  | "starting"
  | "ready"
  | "error";

// "progress" is a deduped milestone for the status line; "output" is one raw line of `docker compose up`.
export type LaunchEvent =
  | { kind: "progress"; phase: LaunchPhase; message: string }
  | { kind: "output"; line: string };

const MAX_BUFFERED = 500; // cap replay history so a big pull can't grow unbounded

interface Channel {
  events: LaunchEvent[]; // buffered history so a late subscriber catches up
  subs: Set<(e: LaunchEvent) => void>;
  done: boolean;
  lastMessage: string;
  cleanupTimer?: ReturnType<typeof setTimeout>;
}

const channels = new Map<string, Channel>();

function getChannel(sessionId: string): Channel {
  let c = channels.get(sessionId);
  if (!c) {
    c = { events: [], subs: new Set(), done: false, lastMessage: "" };
    channels.set(sessionId, c);
  }
  return c;
}

export function hasLaunchChannel(sessionId: string): boolean {
  return channels.has(sessionId);
}

/** Channels are keyed by session id. A progress event repeating the previous message is dropped: compose prints one line per layer. */
export function publishLaunch(sessionId: string, event: LaunchEvent): void {
  const c = getChannel(sessionId);
  if (event.kind === "progress") {
    if (event.message === c.lastMessage) return;
    c.lastMessage = event.message;
  }
  c.events.push(event);
  if (c.events.length > MAX_BUFFERED) c.events.splice(0, c.events.length - MAX_BUFFERED);
  for (const fn of c.subs) fn(event);
  if (isFinalLaunchEvent(event)) {
    c.done = true;
    // Keep the channel briefly so a subscriber that connects right at the end still replays the terminal event, then drop it to avoid leaking memory.
    setTimeout(() => channels.delete(sessionId), 30_000).unref();
  }
}

export function isFinalLaunchEvent(event: LaunchEvent): boolean {
  return event.kind === "progress" && (event.phase === "ready" || event.phase === "error");
}

/** Buffered events are replayed immediately, so a late subscriber misses nothing. */
export function subscribeLaunch(
  sessionId: string,
  fn: (e: LaunchEvent) => void,
): () => void {
  const c = getChannel(sessionId);
  if (c.cleanupTimer) {
    clearTimeout(c.cleanupTimer); // a subscriber returned — cancel pending cleanup
    c.cleanupTimer = undefined;
  }
  for (const ev of c.events) fn(ev); // replay history
  c.subs.add(fn);
  return () => {
    c.subs.delete(fn);
    // If everyone left before a terminal event (client gave up, validation error, etc.), drop the channel after a grace period so it can't leak.
    if (c.subs.size === 0 && !c.done) {
      c.cleanupTimer = setTimeout(() => channels.delete(sessionId), 60_000);
      c.cleanupTimer.unref();
    }
  };
}

/** Returns null for lines that are not milestones. Layer-level lines collapse to one message per phase. */
export function parseComposeLine(raw: string): Extract<LaunchEvent, { kind: "progress" }> | null {
  const line = raw.replace(/\s+/g, " ").trim();
  if (!line) return null;

  // Image-level "Pulling" (e.g. "nginx:latest Pulling"), not "<layer> Pulling fs layer".
  const pulling = line.match(/^(\S+) Pulling$/i);
  if (pulling) return { kind: "progress", phase: "pulling", message: `Downloading image ${pulling[1]}…` };

  if (/\bExtracting\b/i.test(line)) return { kind: "progress", phase: "extracting", message: "Extracting image…" };
  if (/\bDownloading\b/i.test(line)) return { kind: "progress", phase: "pulling", message: "Downloading image…" };
  if (/\b(Pulled|Downloaded newer image|Image is up to date)\b/i.test(line))
    return { kind: "progress", phase: "extracting", message: "Image downloaded" };
  if (/\b(Creating|Created|Starting|Started|Running)\b/i.test(line))
    return { kind: "progress", phase: "starting", message: "Starting containers…" };

  return null;
}
