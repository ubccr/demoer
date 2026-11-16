import type { Duplex } from "node:stream"
import type { WSContext } from "hono/ws"
import { execSession } from "./docker.js"
import { wsLog as log } from "../debug.js"

// The server owns each exec, not the browser: a Docker exec cannot be re-attached once its stream closes, and closing the stream does not kill the process.

const WS_OPEN = 1

// Covers a blip plus a screenful of scrollback while keeping idle terminals cheap.
const RING_BYTES = 256 * 1024

// Two limits because closing a terminal does not kill its shell: the map only counts reachable terminals, so the spawn counter is the real bound. It resets in killSessionTerminals.
const MAX_TERMINALS_PER_SESSION = 20
const MAX_SPAWNS_PER_SESSION = 60

export interface LiveTerminal {
  sessionId: string
  termId: string
  service: string
  execId: string
  socket: Duplex
  // Replayed in full on every attach. Clients keep no offset, so there is no shared counter to desync.
  chunks: Buffer[]
  bufferedBytes: number
  clients: Set<WSContext>
  ended: boolean
}

const terminals = new Map<string, LiveTerminal>()

// Includes execs whose terminal was closed: their shell is still running.
const spawnsBySession = new Map<string, number>()

const keyOf = (sessionId: string, termId: string): string => `${sessionId}:${termId}`

// Carries only the sessionId: resolving the owner needs sessions.ts, which already imports this module.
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

// The data handler is installed here, not on attach, so output is drained with no client connected (see `append`).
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
    // Errors after teardown are expected — finish() destroys the socket — and must not be logged as failures, but the listener has to stay registered.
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

// Must run even with no listener: an unread Duplex fills Node's buffer, which blocks the container process on its next PTY write.
function append(term: LiveTerminal, chunk: Buffer): void {
  term.chunks.push(chunk)
  term.bufferedBytes += chunk.length

  let trimmed = false
  while (term.bufferedBytes > RING_BYTES && term.chunks.length > 1) {
    const dropped = term.chunks.shift()!
    term.bufferedBytes -= dropped.length
    trimmed = true
  }

  // After dropping from the front, resume at a line boundary: a replay that starts mid-escape-sequence renders as garbage, and an ANSI sequence never spans a newline.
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

// Close clients cleanly so the frontend treats it as a deliberate end and does not reconnect.
function finish(term: LiveTerminal, reason: string): void {
  if (term.ended) return
  term.ended = true
  // Delete by identity, not key: two simultaneous attaches can both exec a shell, and the loser's `end` would otherwise evict the live terminal.
  const key = keyOf(term.sessionId, term.termId)
  if (terminals.get(key) === term) terminals.delete(key)
  log.info({ sessionId: term.sessionId, termId: term.termId, reason }, "terminal ended")

  // Drop only the data and end handlers. The `error` listener stays: an error during teardown with no listener crashes the process.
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

// Replays the whole ring. A client-tracked byte offset desynced silently in both directions (backend restart, or an offset older than the ring), losing or duplicating output.
export function attachClient(term: LiveTerminal, ws: WSContext): void {
  term.clients.add(ws)

  if (ws.readyState === WS_OPEN) {
    // Bracket the replay so the client mutes its upstream: xterm answers replayed device queries, and the answers would be typed into the live shell. A string frame is unambiguous because output frames are binary.
    ws.send(JSON.stringify({ type: "replay", state: "start" }))
    for (const chunk of term.chunks) ws.send(new Uint8Array(chunk))
    ws.send(JSON.stringify({ type: "replay", state: "end" }))
  }

  log.debug(
    { sessionId: term.sessionId, termId: term.termId, clients: term.clients.size },
    "terminal client attached",
  )
}

// Deliberately does not touch the exec.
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

// Ending the stream does not kill the container-side process; callers that stop or remove the container get that for free.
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

// Called only from paths that stop or destroy the containers, so this is the one place the spawn counter can go back to zero.
export function killSessionTerminals(sessionId: string): void {
  for (const term of [...terminals.values()]) {
    if (term.sessionId === sessionId) killTerminal(sessionId, term.termId)
  }
  spawnsBySession.delete(sessionId)
}
