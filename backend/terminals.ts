import type { Duplex } from "node:stream"
import type { WSContext } from "hono/ws"
import { execSession } from "./docker.js"
import { wsLog as log } from "./debug.js"

// Durable server-side terminals.
//
// A Docker exec cannot be re-attached: once its hijacked stream is closed the
// process is unreachable forever (a second exec/start just answers "exec command
// <id> is already running"). Ending the stream doesn't kill the process either,
// so a browser-owned exec leaks a shell on every disconnect.
//
// So the server — not the browser — owns the exec. We hold the Duplex for the
// life of the tutorial and let WebSockets attach and detach from it. A reconnect
// or a page reload resumes the *same* shell with its running command intact, and
// nothing needs to be installed in the image.

const WS_OPEN = 1

// Retained output per terminal, replayed to clients that (re)attach. Big enough
// to cover a blip plus a screenful of scrollback, small enough that many idle
// terminals stay cheap.
const RING_BYTES = 256 * 1024

// Guards against a client minting unbounded termIds to spawn execs. Two limits,
// because closing a terminal does not kill its container-side process: the map
// only tracks terminals we can still reach, so counting it alone would let a
// client churn open/close forever and spawn unbounded *real* shells. The spawn
// counter is the honest bound; it resets only when the containers are actually
// destroyed (see killSessionTerminals).
const MAX_TERMINALS_PER_SESSION = 20
const MAX_SPAWNS_PER_SESSION = 60

export interface LiveTerminal {
  sessionId: string
  termId: string
  service: string
  execId: string
  socket: Duplex
  // Ring of recent output, replayed in full to every client that attaches. The
  // server is the sole owner of terminal history — clients keep no offset and
  // reset their xterm before a replay, so there is no shared counter to desync.
  chunks: Buffer[]
  bufferedBytes: number
  clients: Set<WSContext>
  ended: boolean
}

const terminals = new Map<string, LiveTerminal>()

// Execs ever started per session, including ones whose terminal has since been
// closed (their shell is still running in the container).
const spawnsBySession = new Map<string, number>()

const keyOf = (sessionId: string, termId: string): string => `${sessionId}:${termId}`

// --- change notifications ---
//
// Fired whenever a session's set of live terminals changes, so other browser
// tabs on the same session can reconcile their tab bar. Carries only the
// sessionId: resolving the owner needs sessions.ts, and importing it here would
// close an import cycle (sessions.ts already imports this module).
type TerminalEventListener = (sessionId: string) => void
const terminalListeners = new Set<TerminalEventListener>()

export function subscribeTerminalEvents(fn: TerminalEventListener): () => void {
  terminalListeners.add(fn)
  return () => terminalListeners.delete(fn)
}

function emitTerminalChange(sessionId: string): void {
  for (const fn of terminalListeners) {
    try {
      fn(sessionId)
    } catch (err) {
      log.error({ err, sessionId }, "terminal event listener threw")
    }
  }
}

export function countTerminals(sessionId: string): number {
  let n = 0
  for (const t of terminals.values()) if (t.sessionId === sessionId) n++
  return n
}

// Live terminals for a session, so the client can rebuild its tab bar after a
// reload and reattach to every shell it had open.
export function listTerminals(sessionId: string): { termId: string; service: string }[] {
  const out: { termId: string; service: string }[] = []
  for (const t of terminals.values()) {
    if (t.sessionId === sessionId && !t.ended) out.push({ termId: t.termId, service: t.service })
  }
  return out
}

export function getTerminal(sessionId: string, termId: string): LiveTerminal | undefined {
  return terminals.get(keyOf(sessionId, termId))
}

interface CreateOpts {
  sessionId: string
  termId: string
  service: string
  containerId: string
  shell: string
  user: string
  workdir: string
}

// Find the existing terminal for this id, or exec a new shell. The data handler
// is installed here (not on attach) so output is drained even with no client
// connected — see the note on backpressure in `append`.
export async function getOrCreateTerminal(opts: CreateOpts): Promise<LiveTerminal> {
  const key = keyOf(opts.sessionId, opts.termId)
  const existing = terminals.get(key)
  if (existing && !existing.ended) return existing

  if (countTerminals(opts.sessionId) >= MAX_TERMINALS_PER_SESSION) {
    throw new Error(`terminal limit reached for session ${opts.sessionId}`)
  }
  const spawns = spawnsBySession.get(opts.sessionId) ?? 0
  if (spawns >= MAX_SPAWNS_PER_SESSION) {
    throw new Error(`terminal spawn limit reached for session ${opts.sessionId}`)
  }
  spawnsBySession.set(opts.sessionId, spawns + 1)

  const handle = await execSession(opts.containerId, opts.shell, opts.user, opts.workdir)
  const term: LiveTerminal = {
    sessionId: opts.sessionId,
    termId: opts.termId,
    service: opts.service,
    execId: handle.execId,
    socket: handle.socket,
    chunks: [],
    bufferedBytes: 0,
    clients: new Set(),
    ended: false,
  }
  terminals.set(key, term)

  handle.socket.on("data", (chunk: Buffer) => append(term, chunk))
  handle.socket.on("end", () => finish(term, "stream ended"))
  handle.socket.on("error", (err: Error) => {
    // Errors after teardown are expected — finish() destroys the socket — and
    // must not be logged as failures, but the listener has to stay registered.
    if (term.ended) return
    log.error({ err, sessionId: term.sessionId, termId: term.termId }, "terminal stream error")
    finish(term, "stream error")
  })

  log.info(
    { sessionId: opts.sessionId, termId: opts.termId, service: opts.service },
    "terminal created",
  )
  emitTerminalChange(opts.sessionId)
  return term
}

// Buffer output and fan it out to every attached client.
//
// This must run whether or not anyone is listening: an unread Duplex fills Node's
// internal buffer, which closes the TCP window toward dockerd, which blocks the
// container process on its next PTY write. Draining is what keeps a detached
// terminal's program running.
function append(term: LiveTerminal, chunk: Buffer): void {
  term.chunks.push(chunk)
  term.bufferedBytes += chunk.length

  let trimmed = false
  while (term.bufferedBytes > RING_BYTES && term.chunks.length > 1) {
    const dropped = term.chunks.shift()!
    term.bufferedBytes -= dropped.length
    trimmed = true
  }

  // Having dropped from the front, resume at a line boundary. The ring is replayed
  // into a freshly reset xterm, so a buffer starting mid-escape-sequence renders
  // as garbage on the first line. An ANSI sequence never spans a newline, so the
  // byte after one is always a safe place to start.
  if (trimmed && term.chunks.length > 0) {
    const first = term.chunks[0]!
    const nl = first.indexOf(0x0a)
    if (nl >= 0 && nl < first.length - 1) {
      term.chunks[0] = first.subarray(nl + 1)
      term.bufferedBytes -= nl + 1
    }
  }

  for (const ws of term.clients) {
    if (ws.readyState === WS_OPEN) ws.send(new Uint8Array(chunk))
  }
}

// The shell exited (or the stream broke). Close attached clients *cleanly* so the
// frontend treats it as a deliberate end and doesn't try to reconnect.
function finish(term: LiveTerminal, reason: string): void {
  if (term.ended) return
  term.ended = true
  // Delete by identity, not just by key. Two clients attaching at the same instant
  // can both miss the lookup in getOrCreateTerminal and both exec a shell; the
  // loser is orphaned under a key the winner now owns. Without this check the
  // orphan's eventual `end` would evict the *live* terminal from the registry,
  // hiding it from listTerminals and killSessionTerminals while it kept running.
  const key = keyOf(term.sessionId, term.termId)
  if (terminals.get(key) === term) terminals.delete(key)
  log.info({ sessionId: term.sessionId, termId: term.termId, reason }, "terminal ended")

  // Let go of the stream. Ending it does not kill the container-side process, so
  // without this the shell keeps writing into a ring nobody will ever read and
  // the wrapper Duplex, its demux transform, and the hijacked dockerd connection
  // all stay alive for the rest of the session.
  //
  // Drop only the handlers we installed: the `error` listener stays, because a
  // stream that errors during teardown with no listener takes the process down
  // with an unhandled 'error' event. It no-ops once `ended` is set.
  term.socket.removeAllListeners("data")
  term.socket.removeAllListeners("end")
  term.socket.destroy()
  term.chunks = []
  term.bufferedBytes = 0

  for (const ws of term.clients) {
    try {
      ws.close(1000, "terminal ended")
    } catch {
      /* already gone */
    }
  }
  term.clients.clear()
  emitTerminalChange(term.sessionId)
}

// Attach a client and replay the whole retained ring. The client resets its xterm
// on connect and rebuilds from this, so the server's ring is the only copy of
// terminal history that matters.
//
// An earlier design had the client track a byte offset and the server send only
// the delta. That made the two sides share a counter, and it desynced silently in
// both directions: the server's counter restarts with a new exec (backend
// restart) while the client's does not, and a client whose offset falls behind
// the ring never receives the dropped span yet still counts only what arrived.
// One is silent data loss, the other silent duplication. Replaying everything
// keeps history in exactly one place.
export function attachClient(term: LiveTerminal, ws: WSContext): void {
  term.clients.add(ws)

  if (ws.readyState === WS_OPEN) {
    // Bracket the replay so the client can mute its upstream while it parses.
    // Retained output contains device queries the program asked earlier — cursor
    // position, device attributes, foreground/background colour — and a terminal
    // emulator answers those as it parses, with no way to tell a replayed
    // question from a live one. Unmuted, the answers are delivered to whatever
    // is on the PTY *now* (usually a shell at a prompt, echoing) and show up as
    // typed junk. Server->client payloads are otherwise always binary, so a
    // string frame is unambiguous.
    ws.send(JSON.stringify({ type: "replay", state: "start" }))
    for (const chunk of term.chunks) ws.send(new Uint8Array(chunk))
    ws.send(JSON.stringify({ type: "replay", state: "end" }))
  }

  log.debug(
    { sessionId: term.sessionId, termId: term.termId, clients: term.clients.size },
    "terminal client attached",
  )
}

// Detach a client. Deliberately does NOT touch the exec — that's the whole point.
export function detachClient(term: LiveTerminal, ws: WSContext): void {
  term.clients.delete(ws)
  log.debug(
    { sessionId: term.sessionId, termId: term.termId, clients: term.clients.size },
    "terminal client detached",
  )
}

export function writeInput(term: LiveTerminal, data: string | Buffer): void {
  if (term.ended || !term.socket.writable) return
  term.socket.write(data)
}

// Explicitly tear a terminal down (tab closed, or the session is going away).
// NOTE: ending the stream does not kill the container-side process — that needs
// the session-wide SIGHUP work. Callers that also stop or remove the container
// (delete/reset/stop) get the process cleanup for free.
export function killTerminal(sessionId: string, termId: string): void {
  const term = terminals.get(keyOf(sessionId, termId))
  if (!term) return
  try {
    term.socket.end()
  } catch {
    /* best-effort */
  }
  finish(term, "killed")
}

// Called only from paths that stop or destroy the containers (delete / reset /
// idle-stop), which genuinely kills every exec'd process — so this is the one
// point where the spawn counter can honestly go back to zero.
export function killSessionTerminals(sessionId: string): void {
  for (const term of [...terminals.values()]) {
    if (term.sessionId === sessionId) killTerminal(sessionId, term.termId)
  }
  spawnsBySession.delete(sessionId)
}
