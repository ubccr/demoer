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

// Guards against a client minting unbounded termIds to spawn execs.
const MAX_TERMINALS_PER_SESSION = 20

export interface LiveTerminal {
  sessionId: string
  termId: string
  service: string
  execId: string
  socket: Duplex
  // Ring of recent output. `baseOffset` is the absolute byte offset of chunks[0];
  // `totalBytes` is the absolute offset just past the newest byte.
  chunks: Buffer[]
  bufferedBytes: number
  baseOffset: number
  totalBytes: number
  clients: Set<WSContext>
  ended: boolean
}

const terminals = new Map<string, LiveTerminal>()

const keyOf = (sessionId: string, termId: string): string => `${sessionId}:${termId}`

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

  const handle = await execSession(opts.containerId, opts.shell, opts.user, opts.workdir)
  const term: LiveTerminal = {
    sessionId: opts.sessionId,
    termId: opts.termId,
    service: opts.service,
    execId: handle.execId,
    socket: handle.socket,
    chunks: [],
    bufferedBytes: 0,
    baseOffset: 0,
    totalBytes: 0,
    clients: new Set(),
    ended: false,
  }
  terminals.set(key, term)

  handle.socket.on("data", (chunk: Buffer) => append(term, chunk))
  handle.socket.on("end", () => finish(term, "stream ended"))
  handle.socket.on("error", (err: Error) => {
    log.error({ err, sessionId: term.sessionId, termId: term.termId }, "terminal stream error")
    finish(term, "stream error")
  })

  log.info(
    { sessionId: opts.sessionId, termId: opts.termId, service: opts.service },
    "terminal created",
  )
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
  term.totalBytes += chunk.length

  while (term.bufferedBytes > RING_BYTES && term.chunks.length > 1) {
    const dropped = term.chunks.shift()!
    term.bufferedBytes -= dropped.length
    term.baseOffset += dropped.length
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
  terminals.delete(keyOf(term.sessionId, term.termId))
  log.info({ sessionId: term.sessionId, termId: term.termId, reason }, "terminal ended")
  for (const ws of term.clients) {
    try {
      ws.close(1000, "terminal ended")
    } catch {
      /* already gone */
    }
  }
  term.clients.clear()
}

// Attach a client, replaying everything it hasn't seen. `from` is the absolute
// byte offset the client has already rendered; a fresh mount sends 0 and gets the
// whole retained buffer (so a reload restores scrollback), while a reconnecting
// xterm sends its running count and receives only what it missed — no duplicates.
export function attachClient(term: LiveTerminal, ws: WSContext, from: number): void {
  term.clients.add(ws)

  const start = Math.max(from, term.baseOffset)
  if (start < term.totalBytes) {
    let offset = term.baseOffset
    for (const chunk of term.chunks) {
      const chunkEnd = offset + chunk.length
      if (chunkEnd > start) {
        const slice = start > offset ? chunk.subarray(start - offset) : chunk
        if (ws.readyState === WS_OPEN) ws.send(new Uint8Array(slice))
      }
      offset = chunkEnd
    }
  }

  log.debug(
    { sessionId: term.sessionId, termId: term.termId, from, clients: term.clients.size },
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

export function killSessionTerminals(sessionId: string): void {
  for (const term of [...terminals.values()]) {
    if (term.sessionId === sessionId) killTerminal(sessionId, term.termId)
  }
}
