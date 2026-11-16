import { afterEach, describe, expect, it, vi } from "vitest"
import { Hono } from "hono"

/** client-key.ts reads its settings when it loads, so each case loads a fresh copy under its own environment. */
async function keyFor(env: Record<string, string>, peer: string, forwardedFor?: string): Promise<string> {
  vi.resetModules()
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  const { clientKey } = await import("../src/http/client-key.js")
  const app = new Hono().get("/", (c) => c.text(clientKey(c)))
  const res = await app.request(
    "/",
    { headers: forwardedFor ? { "x-forwarded-for": forwardedFor } : {} },
    { incoming: { socket: { remoteAddress: peer } } },
  )
  return res.text()
}

describe("clientKey", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("uses the socket address and ignores the header when nothing proxies", async () => {
    expect(await keyFor({ TRUSTED_PROXY_HOPS: "0" }, "127.0.0.1", "203.0.113.7")).toBe("127.0.0.1")
  })

  it("takes the entry its own proxy appended, not the one the client wrote", async () => {
    const env = { TRUSTED_PROXY_HOPS: "1" }
    expect(await keyFor(env, "127.0.0.1", "203.0.113.7")).toBe("203.0.113.7")
    expect(await keyFor(env, "::ffff:127.0.0.1", "198.51.100.1, 203.0.113.7")).toBe("203.0.113.7")
    expect(await keyFor(env, "::1", "198.51.100.1, 203.0.113.7")).toBe("203.0.113.7")
  })

  it("counts from the right through two proxies", async () => {
    expect(await keyFor({ TRUSTED_PROXY_HOPS: "2" }, "127.0.0.1", "198.51.100.1, 203.0.113.7, 10.0.0.2")).toBe("203.0.113.7")
  })

  it("falls back to the socket address when the header is missing or shorter than the proxy chain", async () => {
    expect(await keyFor({ TRUSTED_PROXY_HOPS: "1" }, "127.0.0.1")).toBe("127.0.0.1")
    expect(await keyFor({ TRUSTED_PROXY_HOPS: "2" }, "127.0.0.1", "203.0.113.7")).toBe("127.0.0.1")
  })

  it("does not believe the header from a private or public peer that is not a listed proxy", async () => {
    const env = { TRUSTED_PROXY_HOPS: "1" }
    expect(await keyFor(env, "10.0.0.9", "203.0.113.7")).toBe("10.0.0.9")
    expect(await keyFor(env, "192.168.1.20", "203.0.113.7")).toBe("192.168.1.20")
    expect(await keyFor(env, "198.51.100.4", "203.0.113.7")).toBe("198.51.100.4")
  })

  it("believes a proxy listed in TRUSTED_PROXY_ADDRS", async () => {
    const env = { TRUSTED_PROXY_HOPS: "1", TRUSTED_PROXY_ADDRS: " 10.0.0.9 , 198.51.100.4" }
    expect(await keyFor(env, "10.0.0.9", "203.0.113.7")).toBe("203.0.113.7")
    expect(await keyFor(env, "::ffff:198.51.100.4", "203.0.113.7")).toBe("203.0.113.7")
    expect(await keyFor(env, "10.0.0.10", "203.0.113.7")).toBe("10.0.0.10")
  })
})
