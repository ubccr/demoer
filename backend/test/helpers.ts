import { eq } from "drizzle-orm"
import { app } from "../src/app.js"
import { db, schema } from "../src/db/index.js"

export interface Reply {
  status: number
  // Null when the body is not JSON.
  json: any
  text: string
  headers: Headers
}

let nextAddress = 1

/** A browser-like caller: keeps its cookies and has its own address, so the per-address rate limits never couple two clients. */
export function client() {
  let cookie = ""
  const address = `192.0.2.${nextAddress++}`

  async function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await app.request(
      path,
      {
        method,
        headers: {
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          origin: "http://localhost:3000",
          cookie,
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      // What @hono/node-server provides on a real connection; clientKey reads the address from it.
      { incoming: { socket: { remoteAddress: address } } },
    )
    const setCookies = res.headers.getSetCookie()
    if (setCookies.length > 0) cookie = setCookies.map((c) => c.split(";")[0]).join("; ")
    const text = await res.text()
    let json: unknown = null
    try {
      json = JSON.parse(text)
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, text, headers: res.headers }
  }

  /** For a body that is not JSON, such as a multipart upload. */
  async function raw(path: string, body: FormData): Promise<Response> {
    return app.request(path, { method: "POST", headers: { origin: "http://localhost:3000", cookie }, body }, { incoming: { socket: { remoteAddress: address } } })
  }

  return {
    raw,
    cookie: () => cookie,
    get: (path: string, headers?: Record<string, string>) => request("GET", path, undefined, headers),
    post: (path: string, body: unknown = {}, headers?: Record<string, string>) => request("POST", path, body, headers),
    request,
    clearCookies: () => {
      cookie = ""
    },
  }
}

export type Client = ReturnType<typeof client>

const PASSWORD = "a long enough password"

/** Registers through the API, then enables the account and sets its role the way an admin would. */
export async function signedInAs(role: "admin" | "teacher" | "user", name: string = role): Promise<Client> {
  const c = client()
  const email = `${name}@example.test`
  await c.post("/api/auth/sign-up/email", { email, password: PASSWORD, name })
  db.update(schema.user).set({ role, banned: false, banReason: null }).where(eq(schema.user.email, email)).run()
  const res = await c.post("/api/auth/sign-in/email", { email, password: PASSWORD })
  if (res.status !== 200) throw new Error(`sign-in as ${role} failed: ${res.text}`)
  return c
}

export { PASSWORD }
