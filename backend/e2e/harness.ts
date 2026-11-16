import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import net from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import Database from "better-sqlite3"
import WebSocket from "ws"

const backendDir = join(dirname(fileURLToPath(import.meta.url)), "..")
const tsx = join(backendDir, "node_modules", ".bin", "tsx")
const SESSION_PROJECT = /^demoer-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function docker(...args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8" }).trim()
}

export function dockerWithInput(input: string, ...args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", input, stdio: ["pipe", "pipe", "ignore"] }).trim()
}

/** Compose projects that the app treats as its sessions, running or not. */
export function sessionProjects(): string[] {
  const projects = docker("ps", "-a", "--filter", "label=com.docker.compose.project", "--format", '{{.Label "com.docker.compose.project"}}')
  return [...new Set(projects.split("\n").filter((p) => SESSION_PROJECT.test(p)))]
}

export function projectContainers(sessionId: string): string[] {
  return docker("ps", "-a", "-q", "--filter", `label=com.docker.compose.project=demoer-${sessionId}`).split("\n").filter(Boolean)
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })
}

export async function waitFor<T>(what: string, check: () => Promise<T | false | undefined | null> | T | false | undefined | null, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

export interface Reply {
  status: number
  // Null when the body is not JSON.
  json: any
  text: string
  headers: http.IncomingHttpHeaders
}

export interface App {
  port: number
  contentDir: string
  adminToken: string
  /** The server's log so far, for a failing test's message. */
  log(): string
  /** Stops the server and starts it again on the same database, as a deployment restart does. */
  restart(env?: Record<string, string>): Promise<void>
  stop(): Promise<void>
  /** Direct access to the database file, for what the API cannot do, such as enabling an account. */
  sql(statement: string, ...params: unknown[]): void
  client(): Client
  /** A request to a proxied tutorial service: `service-port-shortId.localhost`. */
  proxy(host: string, path: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<Reply>
  proxyWebSocket(host: string, path: string, message: string): Promise<string[]>
}

export interface Client {
  get(path: string): Promise<Reply>
  post(path: string, body?: unknown): Promise<Reply>
  cookie(): string
  /** Reads a Server-Sent Events stream until `until` returns true or the server closes it. */
  events(path: string, until: (event: string, data: string) => boolean, timeoutMs?: number): Promise<{ status: number; events: [string, string][] }>
  /** Opens a terminal, types `input`, and resolves with the output once it contains `expected`. */
  terminal(sessionId: string, opts: { service?: string; term?: string; input: string; expected: string }): Promise<{ output: string; closeCode?: number; httpStatus?: number }>
}

function request(port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (c: Buffer) => chunks.push(c))
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString()
        let json: unknown = null
        try {
          json = JSON.parse(text)
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode ?? 0, json, text, headers: res.headers })
      })
    })
    req.on("error", reject)
    req.end(body)
  })
}

/** Starts the real server against a temporary database and a copy of the fixture tutorials. */
export async function startApp(): Promise<App> {
  // The app removes every demoer-<uuid> compose project it has no row for when it starts, so on a host with real sessions this suite would delete them.
  const existing = sessionProjects()
  if (existing.length > 0) {
    throw new Error(`refusing to run: this Docker host has demoer sessions (${existing.join(", ")}), and the server under test would remove them at start-up`)
  }

  const dir = mkdtempSync(join(tmpdir(), "demoer-e2e-"))
  const contentDir = join(dir, "content")
  const dbPath = join(dir, "demoer.db")
  cpSync(join(backendDir, "e2e", "fixtures", "content"), contentDir, { recursive: true })
  const port = await freePort()
  const origin = `http://localhost:${port}`

  const baseEnv: Record<string, string> = {
    ...(process.env as Record<string, string>),
    DATABASE_URL: dbPath,
    CONTENT_DIR: contentDir,
    BACKEND_PORT: String(port),
    BACKEND_HOST: "127.0.0.1",
    FRONTEND_URL: origin,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: "e2e-secret-e2e-secret-e2e-secret-0123",
    FRONTEND_DIST: join(dir, "no-frontend"),
    TRUSTED_PROXY_HOPS: "0",
    PROXY_HOST_ENABLED: "true",
    PROXY_HOST_DOMAIN: "localhost",
    ALLOW_COMPOSE_EDITING: "true",
    ADMIN_EMAIL: "admin@example.test",
    LOG_LEVEL: "info",
  }
  execFileSync(tsx, ["src/index.ts", "migrate"], { cwd: backendDir, env: baseEnv })

  let child: ChildProcess | null = null
  let log = ""

  async function start(env: Record<string, string> = {}): Promise<void> {
    child = spawn(tsx, ["src/index.ts"], { cwd: backendDir, env: { ...baseEnv, ...env }, stdio: ["ignore", "pipe", "pipe"] })
    child.stdout?.on("data", (d: Buffer) => (log += d))
    child.stderr?.on("data", (d: Buffer) => (log += d))
    const started = child
    await waitFor("the server to listen", () => {
      if (started.exitCode !== null) throw new Error(`the server exited during start-up:\n${log}`)
      return log.includes("Backend running")
    })
  }

  async function stop(): Promise<void> {
    const stopping = child
    child = null
    if (!stopping || stopping.exitCode !== null) return
    await new Promise<void>((resolve) => {
      stopping.once("exit", () => resolve())
      stopping.kill("SIGTERM")
    })
  }

  await start()
  // On its first start the server creates the admin account and logs a one-time link for setting its password.
  const adminToken = await waitFor("the admin password link", () => /set-password#token=([A-Za-z0-9_-]+)/.exec(log)?.[1], 10_000)

  function client(): Client {
    let cookie = ""
    const send = async (method: string, path: string, body?: unknown): Promise<Reply> => {
      const res = await request(
        port,
        method,
        path,
        { origin, cookie, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body !== undefined ? JSON.stringify(body) : undefined,
      )
      const setCookies = res.headers["set-cookie"] ?? []
      if (setCookies.length > 0) cookie = setCookies.map((c) => c.split(";")[0]).join("; ")
      return res
    }
    return {
      get: (path) => send("GET", path),
      post: (path, body = {}) => send("POST", path, body),
      cookie: () => cookie,
      events(path, until, timeoutMs = 240_000) {
        return new Promise((resolve, reject) => {
          const events: [string, string][] = []
          const req = http.get({ host: "127.0.0.1", port, path, headers: { cookie } }, (res) => {
            const status = res.statusCode ?? 0
            const finish = () => {
              clearTimeout(timer)
              req.destroy()
              resolve({ status, events })
            }
            if (status !== 200) return finish()
            let buffer = ""
            res.on("data", (chunk: Buffer) => {
              buffer += chunk
              let end
              while ((end = buffer.indexOf("\n\n")) >= 0) {
                const block = buffer.slice(0, end)
                buffer = buffer.slice(end + 2)
                const event = /^event: (.*)$/m.exec(block)?.[1] ?? "message"
                const data = /^data: ?(.*)$/m.exec(block)?.[1] ?? ""
                events.push([event, data])
                if (until(event, data)) return finish()
              }
            })
            res.on("end", finish)
          })
          const timer = setTimeout(() => {
            req.destroy()
            reject(new Error(`event stream ${path} did not finish; saw ${JSON.stringify(events.slice(-5))}`))
          }, timeoutMs)
          req.on("error", () => {
            /* destroyed by finish or the timeout */
          })
        })
      },
      terminal(sessionId, { service, term, input, expected }) {
        return new Promise((resolve) => {
          const query = new URLSearchParams({ id: sessionId, ...(service ? { service } : {}), ...(term ? { term } : {}) })
          const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/session?${query}`, { headers: { cookie, origin } })
          let output = ""
          const done = (extra: { closeCode?: number; httpStatus?: number } = {}) => {
            clearTimeout(timer)
            ws.removeAllListeners()
            ws.on("error", () => {})
            ws.close()
            resolve({ output, ...extra })
          }
          const timer = setTimeout(() => done(), 30_000)
          // The replay markers arrive as text frames; the shell's output is binary.
          ws.on("open", () => setTimeout(() => ws.send(input), 300))
          ws.on("message", (data: Buffer, isBinary: boolean) => {
            if (!isBinary) return
            output += data.toString()
            if (output.includes(expected)) done()
          })
          ws.on("close", (closeCode: number) => done({ closeCode }))
          ws.on("unexpected-response", (_req, res) => done({ httpStatus: res.statusCode }))
          ws.on("error", () => {})
        })
      },
    }
  }

  return {
    port,
    contentDir,
    adminToken,
    log: () => log,
    client,
    stop: async () => {
      await stop()
      rmSync(dir, { recursive: true, force: true })
    },
    restart: async (env) => {
      await stop()
      log = ""
      await start(env)
    },
    sql(statement, ...params) {
      const db = new Database(dbPath)
      try {
        db.prepare(statement).run(...params)
      } finally {
        db.close()
      }
    },
    proxy: (host, path, init = {}) =>
      request(port, init.method ?? "GET", path, { host: `${host}:${port}`, ...init.headers }, init.body),
    proxyWebSocket(host, path, message) {
      return new Promise((resolve) => {
        const received: string[] = []
        const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { host: `${host}:${port}` } })
        const done = () => {
          clearTimeout(timer)
          ws.removeAllListeners()
          ws.on("error", () => {})
          ws.close()
          resolve(received)
        }
        const timer = setTimeout(done, 15_000)
        ws.on("open", () => ws.send(message))
        ws.on("message", (data: Buffer) => {
          received.push(data.toString())
          if (received.some((m) => m.includes(message))) done()
        })
        ws.on("unexpected-response", (_req, res) => {
          received.push(`HTTP ${res.statusCode}`)
          done()
        })
        ws.on("error", (err) => {
          received.push(`error: ${err.message}`)
          done()
        })
      })
    },
  }
}

/** Adds a build context for a tutorial that is written through the API. */
export function writeBuildContext(app: App, slug: string, files: Record<string, string>): void {
  const dir = join(app.contentDir, slug, "container")
  mkdirSync(dir, { recursive: true })
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
}
