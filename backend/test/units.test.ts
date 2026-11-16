import { describe, it, expect } from "vitest"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync } from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { projectState, sessionIdFromProject, summariseHealth } from "../src/sessions/docker.js"
import {
  hasLaunchChannel,
  isFinalLaunchEvent,
  parseComposeLine,
  publishLaunch,
  subscribeLaunch,
  type LaunchEvent,
} from "../src/sessions/launch-progress.js"
import { probeProtocol } from "../src/sessions/probe.js"
import { sessionShortId } from "../src/sessions/sessions.js"
import { sanitizeAssetName, sniffAssetType } from "../src/tutorials/asset-types.js"
import {
  getLaunchSpec,
  getTutorial,
  isValidSlug,
  listTutorials,
  parseYamlSafely,
} from "../src/tutorials/tutorials.js"
import { insertPage, insertTutorial } from "../src/tutorials/tutorial-store.js"
import { createTopic } from "../src/topic.js"
import { canTeach, isAdmin, isStudent } from "../../shared/roles.js"

const states = (...s: string[]) => s.map((state) => ({ state }))

describe("container states", () => {
  it.each([
    [[], "empty"],
    [["running", "exited"], "running"],
    [["paused", "exited"], "suspended"],
    [["exited", "created"], "stopped"],
  ] as const)("projectState(%j) is %s", (s, want) => {
    expect(projectState(states(...s))).toBe(want)
  })

  it.each([
    [[], "unknown"],
    [["running", "running"], "healthy"],
    [["running", "exited"], "degraded"],
    [["running", "restarting"], "degraded"],
    [["paused", "paused"], "suspended"],
    [["exited", "dead"], "down"],
  ] as const)("summariseHealth(%j) is %s", (s, want) => {
    expect(summariseHealth(states(...s))).toBe(want)
  })

  it("recognises only demoer-<uuid> projects, which is what the startup clean-up removes", () => {
    const id = "0b9f2a55-1c1e-4a57-9d7e-3f6f3f0f8f11"
    expect(sessionIdFromProject(`demoer-${id}`)).toBe(id)
    expect(sessionIdFromProject("demoer")).toBeNull()
    expect(sessionIdFromProject(`demoer-${id}-extra`)).toBeNull()
    expect(sessionIdFromProject(`other-${id}`)).toBeNull()
    expect(sessionIdFromProject(undefined)).toBeNull()
  })

  it("shortens a session id to 12 hex characters for proxy hostnames", () => {
    expect(sessionShortId("0b9f2a55-1c1e-4a57-9d7e-3f6f3f0f8f11")).toBe("0b9f2a551c1e")
  })
})

describe("launch progress", () => {
  it("maps compose output to milestones", () => {
    expect(parseComposeLine("nginx:alpine Pulling")).toMatchObject({ phase: "pulling", message: "Downloading image nginx:alpine…" })
    expect(parseComposeLine("a1b2c3 Extracting  12MB/30MB")).toMatchObject({ phase: "extracting" })
    expect(parseComposeLine("Container demoer-x-shell-1  Started")).toMatchObject({ phase: "starting" })
    expect(parseComposeLine("   ")).toBeNull()
    expect(parseComposeLine("something else entirely")).toBeNull()
  })

  it("replays history to a late subscriber and drops a repeated progress message", () => {
    const id = "launch-replay"
    publishLaunch(id, { kind: "progress", phase: "pulling", message: "Downloading image…" })
    publishLaunch(id, { kind: "progress", phase: "pulling", message: "Downloading image…" })
    publishLaunch(id, { kind: "output", line: "layer 1" })
    publishLaunch(id, { kind: "output", line: "layer 1" })

    const seen: LaunchEvent[] = []
    const unsubscribe = subscribeLaunch(id, (ev) => seen.push(ev))
    expect(seen.map((e) => e.kind)).toEqual(["progress", "output", "output"])

    publishLaunch(id, { kind: "progress", phase: "ready", message: "Session ready" })
    expect(isFinalLaunchEvent(seen.at(-1)!)).toBe(true)
    unsubscribe()
    expect(hasLaunchChannel(id)).toBe(true)
    expect(hasLaunchChannel("never-published")).toBe(false)
  })
})

describe("topic", () => {
  it("keeps delivering after a listener throws, and stops after unsubscribe", () => {
    const topic = createTopic<number>("test")
    const got: number[] = []
    topic.subscribe(() => {
      throw new Error("boom")
    })
    const off = topic.subscribe((v) => got.push(v))
    topic.emit(1)
    off()
    topic.emit(2)
    expect(got).toEqual([1])
  })
})

describe("protocol probe", () => {
  const listen = (server: net.Server) =>
    new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port)))

  it("reports http for a plain server", async () => {
    const server = http.createServer((_req, res) => res.end("ok"))
    try {
      expect(await probeProtocol(await listen(server))).toBe("http")
    } finally {
      server.close()
    }
  })

  it("reports http, after the timeout, for a server that never answers the handshake", async () => {
    const server = net.createServer(() => {})
    const started = Date.now()
    try {
      expect(await probeProtocol(await listen(server))).toBe("http")
      expect(Date.now() - started).toBeGreaterThanOrEqual(900)
    } finally {
      server.close()
    }
  })

  it("reports nothing for a closed port, so the answer is not cached", async () => {
    const server = net.createServer()
    const port = await listen(server)
    await new Promise((resolve) => server.close(resolve))
    expect(await probeProtocol(port)).toBeNull()
  })

  let cert: { key: Buffer; cert: Buffer } | null = null
  try {
    const dir = mkdtempSync(join(tmpdir(), "demoer-tls-"))
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "1", "-subj", "/CN=localhost"], { stdio: "ignore" })
    cert = { key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }
  } catch {
    /* no openssl on this machine */
  }

  it.skipIf(!cert)("reports https for a server with a self-signed certificate", async () => {
    const server = https.createServer(cert!, (_req, res) => res.end("ok"))
    try {
      expect(await probeProtocol(await listen(server))).toBe("https")
    } finally {
      server.close()
    }
  })
})

describe("slugs and YAML", () => {
  it.each(["a", "hello-shell", "web_and_db2", "x".repeat(64)])("accepts %s", (slug) => {
    expect(isValidSlug(slug)).toBe(true)
  })

  it.each(["", "Hello", "-lead", "a/b", "..", "a.b", "x".repeat(65), "api", "node_modules", 7, null])("rejects %j", (slug) => {
    expect(isValidSlug(slug)).toBe(false)
  })

  it("resolves merge keys the way docker compose does", () => {
    const parsed = parseYamlSafely<{ svc: Record<string, number> }>("base: &b {x: 1}\nsvc:\n  <<: *b\n  y: 2\n")
    expect(parsed?.svc).toEqual({ x: 1, y: 2 })
  })

  it("returns null for scalars, broken YAML and oversized text", () => {
    expect(parseYamlSafely("just a string")).toBeNull()
    expect(parseYamlSafely("services: [oops")).toBeNull()
    expect(parseYamlSafely(`a: "${"x".repeat(300 * 1024)}"`)).toBeNull()
  })

  it("refuses an alias bomb quickly", () => {
    let bomb = "a0: &a0 [x,x,x,x,x,x,x,x,x]\n"
    for (let i = 1; i < 12; i++) bomb += `a${i}: &a${i} [${Array(9).fill(`*a${i - 1}`).join(",")}]\n`
    const started = Date.now()
    expect(parseYamlSafely(bomb)).toBeNull()
    expect(Date.now() - started).toBeLessThan(1000)
  })
})

describe("tutorial sources", () => {
  it("lists disk tutorials and ignores a directory whose name breaks the slug rule", () => {
    expect(listTutorials().map((t) => t.slug)).toEqual(["disk-one", "disk-two"])
  })

  it("reads a disk tutorial's pages in numeric order", () => {
    expect(getTutorial("disk-one")).toMatchObject({ title: "Disk One", pages: [{ page: 1, content: "# One\n" }, { page: 2, content: "# Two\n" }] })
    expect(getTutorial("missing")).toBeNull()
  })

  it("builds a launch spec from the file on disk", () => {
    const spec = getLaunchSpec("disk-one")
    expect(spec).toMatchObject({ primary: "shell", serviceOrder: ["shell", "helper"] })
    expect(spec?.dir.endsWith("/disk-one/container")).toBe(true)
    expect(spec?.composeText).toContain("alpine:3.21")
  })

  it("lets a database row win over the directory of the same name, drafts included", () => {
    const row = insertTutorial({ slug: "disk-two", title: "From DB", composeText: "services:\n  db-svc:\n    image: alpine\n", primaryService: "db-svc" })
    insertPage(row.id, 1, "db page")
    expect(listTutorials().map((t) => t.slug)).toEqual(["disk-one"])
    expect(listTutorials({ includeDrafts: true }).find((t) => t.slug === "disk-two")?.title).toBe("From DB")
    expect(getTutorial("disk-two")?.pages).toMatchObject([{ content: "db page" }])
    expect(getLaunchSpec("disk-two")).toMatchObject({ primary: "db-svc", serviceOrder: ["db-svc"] })
  })

  it("has no launch spec without services, or for an unknown or invalid slug", () => {
    insertTutorial({ slug: "empty-compose", composeText: "services: {}" })
    expect(getLaunchSpec("empty-compose")).toBeNull()
    expect(getLaunchSpec("missing")).toBeNull()
    expect(getLaunchSpec("../etc")).toBeNull()
  })
})

describe("assets", () => {
  it("takes the type from the bytes", () => {
    expect(sniffAssetType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("image/png")
    expect(sniffAssetType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg")
    expect(sniffAssetType(Buffer.from("GIF89a"))).toBe("image/gif")
    expect(sniffAssetType(Buffer.from("RIFF0000WEBPVP8 "))).toBe("image/webp")
    expect(sniffAssetType(Buffer.from("<svg onload=alert(1)>"))).toBeNull()
  })

  it("reduces an uploaded filename to a safe one", () => {
    expect(sanitizeAssetName("../../etc/pass wd.png")).toBe("pass-wd.png")
    expect(sanitizeAssetName("C:\\Users\\me\\shot.PNG")).toBe("shot.PNG")
    expect(sanitizeAssetName("...")).toBeNull()
    expect(sanitizeAssetName("a..b.png")).toBeNull()
  })
})

describe("roles", () => {
  it("separates admin, teacher, user and student", () => {
    expect([isAdmin, canTeach, isStudent].map((f) => f({ role: "admin" }))).toEqual([true, true, false])
    expect([isAdmin, canTeach, isStudent].map((f) => f({ role: "teacher" }))).toEqual([false, true, false])
    expect([isAdmin, canTeach, isStudent].map((f) => f({ role: "user" }))).toEqual([false, false, false])
    expect([isAdmin, canTeach, isStudent].map((f) => f({ role: "student" }))).toEqual([false, false, true])
    expect([isAdmin, canTeach, isStudent].map((f) => f(null))).toEqual([false, false, false])
  })
})
