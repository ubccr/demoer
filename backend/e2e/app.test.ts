import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { randomUUID } from "node:crypto"
import { docker, dockerWithInput, projectContainers, sessionProjects, startApp, waitFor, writeBuildContext, type App, type Client } from "./harness.js"

/** One server for the whole file, and the tests run in order: later ones use the sessions earlier ones started. Needs a Docker daemon. */

const PASSWORD = "a long enough password"
let app: App
let admin: Client

interface SessionReply {
  sessionId: string
  status: string
  services: string[]
  primary: string
  exposedPorts: { service: string; port: number }[]
  proxyConfig: { shortSessionId: string }
}

/** Starts or resumes a tutorial and waits for it to be running, the way the tutorial page does. */
async function launch(c: Client, slug: string): Promise<{ first: SessionReply; ready: SessionReply; events: [string, string][] }> {
  const posted = await c.post("/api/sessions", { slug })
  expect(posted.status, posted.text).toBe(200)
  const first: SessionReply = posted.json
  let events: [string, string][] = []
  if (first.status === "creating") {
    const stream = await c.events(`/api/sessions/${first.sessionId}/launch`, () => false)
    expect(stream.status).toBe(200)
    events = stream.events
  }
  const info = await c.get(`/api/sessions/${first.sessionId}`)
  expect(info.status, `${JSON.stringify(events.slice(-3))}\n${app.log().slice(-2000)}`).toBe(200)
  return { first, ready: info.json, events }
}

const proxyHost = (s: SessionReply, service: string, port: number) => `${service}-${port}-${s.proxyConfig.shortSessionId}.localhost`
const statusOf = async (c: Client, id: string) => (await c.get(`/api/sessions/${id}`)).json?.status as string | undefined

async function registerUser(name: string, role: string): Promise<Client> {
  const c = app.client()
  const email = `${name}@example.test`
  await c.post("/api/auth/sign-up/email", { email, password: PASSWORD, name })
  app.sql("update user set role = ?, banned = 0, ban_reason = null where email = ?", role, email)
  expect((await c.post("/api/auth/sign-in/email", { email, password: PASSWORD })).status).toBe(200)
  return c
}

beforeAll(async () => {
  app = await startApp()
  admin = app.client()
  expect((await admin.post("/api/auth/reset-password", { token: app.adminToken, newPassword: PASSWORD })).status).toBe(200)
  expect((await admin.post("/api/auth/sign-in/email", { email: "admin@example.test", password: PASSWORD })).status).toBe(200)
})

afterAll(async () => {
  if (!app) return
  const mine = await admin.get("/api/status").catch(() => null)
  for (const s of mine?.json?.sessions ?? []) await admin.post(`/api/sessions/${s.sessionId}/delete`).catch(() => {})
  await app.stop()
  // Whatever a failed test left behind.
  for (const project of sessionProjects()) docker("compose", "-p", project, "down", "--volumes")
})

let shell: SessionReply

describe("launching a tutorial", () => {
  it("answers at once and reports progress on the launch stream", async () => {
    const { first, ready, events } = await launch(admin, "shell-demo")
    expect(first).toMatchObject({ status: "creating", services: [], exposedPorts: [] })
    expect(events[0]).toEqual(["progress", expect.stringContaining("Preparing session")])
    expect(events.some(([kind]) => kind === "output")).toBe(true)
    expect(events.at(-1)).toEqual(["progress", expect.stringContaining('"phase":"ready"')])
    shell = ready
  })

  it("lists the services in compose-file order and makes the first one primary", () => {
    expect(shell).toMatchObject({ status: "running", services: ["shell", "helper"], primary: "shell" })
  })

  it("returns the running session when the tutorial is opened again", async () => {
    const { first } = await launch(admin, "shell-demo")
    expect(first).toMatchObject({ sessionId: shell.sessionId, status: "running" })
    expect(sessionProjects()).toEqual([`demoer-${shell.sessionId}`])
  })

  it("shows the session in the caller's list and on the admin status page", async () => {
    expect((await admin.get("/api/sessions/mine")).json).toMatchObject([{ id: shell.sessionId, slug: "shell-demo", status: "running" }])
    const status = (await admin.get("/api/status")).json
    expect(status.sessions).toHaveLength(1)
    expect(status.sessions[0]).toMatchObject({ slug: "shell-demo", running: true, suspended: false, stopped: false, user: { name: "Administrator", role: "admin" } })
    expect(status.sessions[0].containers.map((c: { service: string }) => c.service)).toEqual(["helper", "shell"])
    const health = (await admin.get(`/api/sessions/${shell.sessionId}/containers`)).json
    expect(health.health).toBe("healthy")
  })

  it("answers 404 for a tutorial that does not exist", async () => {
    expect((await admin.post("/api/sessions", { slug: "no-such-tutorial" })).status).toBe(404)
  })
})

describe("terminals", () => {
  it("runs commands in the primary service", async () => {
    const t = await admin.terminal(shell.sessionId, { input: "echo out-$((6*7))\n", expected: "out-42" })
    expect(t.output).toContain("out-42")
  })

  it("uses the shell and working directory from the service's labels", async () => {
    const t = await admin.terminal(shell.sessionId, { service: "helper", input: "echo $0 in $(pwd)\n", expected: "in /tmp" })
    expect(t.output).toMatch(/ash in \/tmp/)
  })

  it("keeps a shell alive across disconnects and replays its output", async () => {
    await admin.terminal(shell.sessionId, { input: "MARK=kept-$((1+1))\n", expected: "MARK=" })
    const again = await admin.terminal(shell.sessionId, { input: "echo $MARK\n", expected: "kept-2" })
    expect(again.output).toContain("kept-2")
  })

  it("opens a second shell in the same service under its own id, then closes it", async () => {
    const term = randomUUID()
    const extra = await admin.terminal(shell.sessionId, { term, input: "echo ${MARK:-fresh}-shell\n", expected: "fresh-shell" })
    expect(extra.output).toContain("fresh-shell")

    const listed = (await admin.get(`/api/sessions/${shell.sessionId}/terminals`)).json.terminals
    expect(listed).toEqual(expect.arrayContaining([{ termId: "shell", service: "shell" }, { termId: "helper", service: "helper" }, { termId: term, service: "shell" }]))

    expect((await admin.post(`/api/sessions/${shell.sessionId}/terminals/${term}/close`)).status).toBe(200)
    const after = (await admin.get(`/api/sessions/${shell.sessionId}/terminals`)).json.terminals
    expect(after.map((t: { termId: string }) => t.termId)).not.toContain(term)
  })

  it("refuses another user's terminal and session, and lets an admin's own through", async () => {
    const other = await registerUser("other", "user")
    expect((await other.get(`/api/sessions/${shell.sessionId}`)).status).toBe(403)
    expect((await other.post(`/api/sessions/${shell.sessionId}/reset`)).status).toBe(403)
    expect((await other.post(`/api/sessions/${shell.sessionId}/delete`)).status).toBe(403)
    const t = await other.terminal(shell.sessionId, { input: "id\n", expected: "uid=" })
    expect(t.httpStatus).toBe(403)
    const anonymous = await app.client().terminal(shell.sessionId, { input: "id\n", expected: "uid=" })
    expect(anonymous.httpStatus).toBe(401)
  })

  it("reports changes on the session event stream", async () => {
    const term = randomUUID()
    const stream = admin.events("/api/sessions/events", (event, data) => event === "terminals" && data === shell.sessionId, 20_000)
    await new Promise((resolve) => setTimeout(resolve, 300))
    await admin.terminal(shell.sessionId, { term, input: "true\n", expected: "#" })
    const { events } = await stream
    expect(events[0]).toEqual(["sessions", "init"])
    expect(events.at(-1)).toEqual(["terminals", shell.sessionId])
    await admin.post(`/api/sessions/${shell.sessionId}/terminals/${term}/close`)
  })
})

describe("resetting", () => {
  it("recreates the containers and volumes and keeps the session id", async () => {
    await admin.terminal(shell.sessionId, { input: "touch /scratch/left-behind /root/left-behind; echo wrote-$((2+2))\n", expected: "wrote-4" })
    const before = projectContainers(shell.sessionId)

    const reset = await admin.post(`/api/sessions/${shell.sessionId}/reset`)
    expect(reset.status, reset.text).toBe(200)
    expect(reset.json).toMatchObject({ sessionId: shell.sessionId, status: "running", services: ["shell", "helper"] })

    const after = projectContainers(shell.sessionId)
    expect(after).toHaveLength(2)
    expect(after.some((id) => before.includes(id))).toBe(false)
    const t = await admin.terminal(shell.sessionId, { input: "echo left=$(ls /scratch /root | grep -c left-behind)\n", expected: "left=0" })
    expect(t.output).toContain("left=0")
  })
})

let echo: SessionReply

describe("the reverse proxy", () => {
  it("builds the tutorial's image and discovers its published ports", async () => {
    echo = (await launch(admin, "echo-demo")).ready
    expect(echo).toMatchObject({ status: "running", services: ["echo"], primary: "echo" })
    expect(echo.exposedPorts.map((p) => p.port).sort()).toEqual([8080, 8443])
  })

  it("reaches a plain-HTTP service and passes the path and query through", async () => {
    const res = await waitFor("the echo service to answer", async () => {
      const r = await app.proxy(proxyHost(echo, "echo", 8080), "/headers?a=1&b=two")
      return r.status === 200 && r
    })
    expect(res.json).toMatchObject({ scheme: "http", url: "/headers?a=1&b=two", method: "GET" })
  })

  it("detects an HTTPS service with a self-signed certificate", async () => {
    const res = await app.proxy(proxyHost(echo, "echo", 8443), "/headers")
    expect(res.status, res.text).toBe(200)
    expect(res.json.scheme).toBe("https")
  })

  it("keeps demoer's credentials away from the container and forwards the rest", async () => {
    const res = await app.proxy(proxyHost(echo, "echo", 8080), "/headers", {
      headers: { cookie: `${admin.cookie()}; theme=dark`, authorization: "Bearer secret", "x-custom": "kept" },
    })
    expect(res.json.headers.cookie).toBe("theme=dark")
    expect(res.json.headers.authorization).toBeUndefined()
    expect(res.json.headers["x-custom"]).toBe("kept")
  })

  it("forwards a request body and does not follow redirects itself", async () => {
    const posted = await app.proxy(proxyHost(echo, "echo", 8080), "/body", { method: "POST", body: "payload-123", headers: { "content-type": "text/plain" } })
    expect(posted.text).toBe("payload-123")
    const redirect = await app.proxy(proxyHost(echo, "echo", 8080), "/redirect")
    expect(redirect.status).toBe(302)
    expect(redirect.headers.location).toBe("/headers")
  })

  it("serves a compressed upstream response as readable text without a stale Content-Encoding", async () => {
    const res = await app.proxy(proxyHost(echo, "echo", 8080), "/gzip", { headers: { "accept-encoding": "gzip" } })
    expect(res.headers["content-encoding"]).toBeUndefined()
    expect(res.text.startsWith("compressed body compressed body")).toBe(true)
  })

  it("drops a Set-Cookie Domain that is wider than the service's own host", async () => {
    const res = await app.proxy(proxyHost(echo, "echo", 8080), "/set-cookie")
    expect(res.headers["set-cookie"]).toEqual(["wide=1; Path=/", "narrow=1; Path=/; HttpOnly"])
  })

  it("carries a WebSocket, over plain and over TLS", async () => {
    const plain = await app.proxyWebSocket(proxyHost(echo, "echo", 8080), "/ws?room=1", "ping")
    expect(plain).toEqual(["url /ws?room=1", "echo: ping"])
    const secure = await app.proxyWebSocket(proxyHost(echo, "echo", 8443), "/ws", "ping-tls")
    expect(secure).toEqual(["url /ws", "echo: ping-tls"])
  })

  it("answers for an unpublished port, an unknown service and an unknown session", async () => {
    expect((await app.proxy(proxyHost(echo, "echo", 9999), "/")).status).toBe(502)
    expect((await app.proxy(proxyHost(echo, "nope", 8080), "/")).status).toBe(404)
    expect((await app.proxy("echo-8080-000000000000.localhost", "/")).status).toBe(404)
    expect(await app.proxyWebSocket(proxyHost(echo, "nope", 8080), "/ws", "x")).toEqual(["HTTP 404"])
  })

  it("leaves the app's own host alone", async () => {
    const res = await app.proxy("localhost", "/api/me")
    expect(res.json).toEqual({ user: null })
  })
})

describe("a tutorial written in the browser", () => {
  const compose = `services:
  work:
    build: .
    image: demoer-e2e-authored
    mem_limit: 64m
    cpus: "0.5"
    pids_limit: 64
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    network_mode: none
    tty: true
    stdin_open: true
    environment:
      - FROM_ENV_FILE=\${GREETING}
    labels:
      - "demoer.shell=/bin/ash"
      - "demoer.workdir=/srv"
  quiet:
    image: alpine:3.21
    command: sleep 3600
    mem_limit: 32m
    cpus: "0.1"
    pids_limit: 16
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    network_mode: none
    labels:
      demoer.exec: "false"
`
  let authored: SessionReply

  it("launches from the saved compose text, with a build context and .env on disk", async () => {
    expect((await admin.post("/api/authoring/tutorials", { slug: "authored", title: "Authored" })).status).toBe(201)
    writeBuildContext(app, "authored", {
      Dockerfile: "FROM alpine:3.21\nRUN echo from-the-build-context > /marker\n",
      ".env": "GREETING=from-dot-env\n",
    })
    const saved = await admin.post("/api/authoring/tutorials/authored/compose", { rev: 1, text: compose })
    // Warnings, such as an untagged image, do not block a save.
    expect(saved.status, saved.text).toBe(200)
    expect(saved.json.lint.filter((f: { severity: string }) => f.severity === "error")).toEqual([])

    authored = (await launch(admin, "authored")).ready
    expect(authored.status).toBe("running")
  })

  it("offers a terminal only for services that allow one", () => {
    expect(authored.services).toEqual(["work"])
    expect(projectContainers(authored.sessionId)).toHaveLength(2)
  })

  it("reads list-form labels, the built image and the .env file", async () => {
    const t = await admin.terminal(authored.sessionId, { service: "work", input: "echo $0 $(pwd) $(cat /marker) $FROM_ENV_FILE\n", expected: "from-dot-env" })
    expect(t.output).toMatch(/ash \/srv from-the-build-context from-dot-env/)
  })

  it("sends a request for a service without a terminal to the primary one", async () => {
    const t = await admin.terminal(authored.sessionId, { service: "quiet", input: "cat /marker\n", expected: "from-the-build-context" })
    expect(t.output).toContain("from-the-build-context")
  })

  it("counts the running session for the compose editor, and picks up an edit on reset", async () => {
    expect((await admin.get("/api/authoring/tutorials/authored/compose")).json.liveSessions).toBe(1)
    const edited = compose.replace("demoer.workdir=/srv", "demoer.workdir=/var")
    expect((await admin.post("/api/authoring/tutorials/authored/compose", { rev: 2, text: edited })).status).toBe(200)
    expect((await admin.post(`/api/sessions/${authored.sessionId}/reset`)).status).toBe(200)
    const t = await admin.terminal(authored.sessionId, { service: "work", input: "echo now-in-$(pwd)\n", expected: "now-in-/var" })
    expect(t.output).toContain("now-in-/var")
  })

  it("lints what compose resolves, not what the author typed", async () => {
    await admin.post("/api/authoring/tutorials", { slug: "sneaky", title: "Sneaky" })
    const text = [
      "services:",
      "  shell:",
      "    image: alpine:${TAG:-latest}",
      '    privileged: "true"',
      '    network_mode: "${NETNS:-host}"',
      '    cap_add: ["${CAP:-ALL}"]',
      "    devices: [/dev/null:/dev/sneaky]",
      "    volumes:",
      "      - ${HOME}:/home-on-host",
      "      - root:/root-on-host",
      "      - ./seed:/seed:ro",
      "    secrets: [shadow]",
      "volumes:",
      "  root:",
      "    driver_opts: { type: none, o: bind, device: / }",
      "secrets:",
      "  shadow:",
      "    file: /etc/shadow",
      "",
    ].join("\n")
    const saved = await admin.post("/api/authoring/tutorials/sneaky/compose", { rev: 1, text })
    expect(saved.status).toBe(422)
    const found = (saved.json.lint as { id: string; path: string }[]).map((f) => `${f.id} ${f.path}`)
    expect(found).toEqual(
      expect.arrayContaining([
        "privileged services.shell.privileged",
        "host-namespace services.shell.network_mode",
        "cap-add-all services.shell.cap_add",
        "host-device services.shell.devices",
        "host-path-mount services.shell.volumes[0]",
        "host-path-mount volumes.root",
        "host-path-mount secrets.shadow",
        "unpinned-image services.shell.image",
      ]),
    )
    expect(found).not.toContain("host-path-mount services.shell.volumes[2]")

    const invalid = await admin.post("/api/authoring/tutorials/sneaky/compose", { rev: 1, text: "services:\n  shell:\n    imagee: alpine:3.21\n" })
    expect(invalid.json.blocking).toMatchObject([{ id: "invalid-compose" }])
  })

  it("fails the launch, and removes the session, when no service has a terminal", async () => {
    await admin.post("/api/authoring/tutorials", { slug: "no-terminal", title: "No terminal" })
    const text = "services:\n  quiet:\n    image: alpine:3.21\n    command: sleep 3600\n    labels:\n      demoer.exec: \"false\"\n"
    const saved = await admin.post("/api/authoring/tutorials/no-terminal/compose", { rev: 1, text })
    const acknowledge = saved.status === 422 ? saved.json.blocking.map((f: { id: string }) => f.id) : []
    if (saved.status === 422) {
      expect((await admin.post("/api/authoring/tutorials/no-terminal/compose", { rev: 1, text, acknowledge })).status).toBe(200)
    }

    const posted = (await admin.post("/api/sessions", { slug: "no-terminal" })).json as SessionReply
    const { events } = await admin.events(`/api/sessions/${posted.sessionId}/launch`, () => false)
    expect(events.at(-1)?.[1]).toContain("no service with a terminal")
    await waitFor("the failed session to be removed", async () => (await admin.get(`/api/sessions/${posted.sessionId}`)).status === 404)
    await waitFor("its containers to be removed", () => projectContainers(posted.sessionId).length === 0)
  })
})

describe("classes", () => {
  it("records what a student starts and removes their session when the class ends", async () => {
    const teacher = await registerUser("teacher", "teacher")
    // A class takes published tutorials; shell-demo is disk-only, which counts as published.
    const cls = (await teacher.post("/api/classes", { name: "Lab", tutorialSlugs: ["shell-demo"], durationMinutes: 30 })).json
    const student = app.client()
    expect((await student.post("/api/classes/join", { code: cls.inviteCode })).status).toBe(200)

    const session = (await launch(student, "shell-demo")).ready
    expect(session.sessionId).not.toBe(shell.sessionId)
    expect((await student.post(`/api/sessions/${session.sessionId}/page`, { page: 2 })).status).toBe(200)

    const detail = (await teacher.get(`/api/classes/${cls.id}`)).json
    expect(detail.totals).toEqual({ joined: 1, started: 1, inTutorial: 1 })
    expect(detail.students[0]).toMatchObject({ tutorialsStarted: 1, currentTutorial: "shell-demo" })
    // A teacher reaches sessions in their own class, and no others.
    expect((await teacher.get(`/api/sessions/${session.sessionId}`)).status).toBe(200)
    expect((await teacher.get(`/api/sessions/${shell.sessionId}`)).status).toBe(403)
    const row = (await admin.get("/api/status")).json.sessions.find((s: { sessionId: string }) => s.sessionId === session.sessionId)
    expect(row).toMatchObject({ className: "Lab", currentPage: 2, user: { role: "student" } })

    expect((await teacher.post(`/api/classes/${cls.id}/end`)).status).toBe(200)
    expect(projectContainers(session.sessionId)).toEqual([])
    expect((await teacher.get(`/api/classes/${cls.id}`)).json.totals.inTutorial).toBe(0)
  })
})

describe("concurrency", () => {
  it("starts one session when the same tutorial is opened twice at once", async () => {
    const user = await registerUser("double", "user")
    const [a, b] = await Promise.all([user.post("/api/sessions", { slug: "shell-demo" }), user.post("/api/sessions", { slug: "shell-demo" })])
    expect(a.json.sessionId).toBe(b.json.sessionId)
    await waitFor("the session to run", async () => (await statusOf(user, a.json.sessionId)) === "running")
    expect((await user.get("/api/sessions/mine")).json).toHaveLength(1)
    expect((await user.post(`/api/sessions/${a.json.sessionId}/delete`)).status).toBe(200)
  })

  it("leaves nothing behind when a session is deleted while it is still starting", async () => {
    const user = await registerUser("impatient", "user")
    const posted = (await user.post("/api/sessions", { slug: "shell-demo" })).json as SessionReply
    expect(posted.status).toBe("creating")
    expect((await user.post(`/api/sessions/${posted.sessionId}/delete`)).status).toBe(200)
    await waitFor("the containers to be gone and stay gone", async () => {
      if (projectContainers(posted.sessionId).length > 0) return false
      await new Promise((resolve) => setTimeout(resolve, 3000))
      return projectContainers(posted.sessionId).length === 0
    })
    expect((await user.get("/api/sessions/mine")).json).toEqual([])
  })

  it("enforces the per-user session limit for new sessions only", async () => {
    const user = await registerUser("greedy", "user")
    await app.restart({ MAX_SESSIONS_PER_USER: "1" })
    const first = (await launch(user, "shell-demo")).ready
    const refused = await user.post("/api/sessions", { slug: "echo-demo" })
    expect(refused.status).toBe(409)
    expect(refused.json.error).toMatch(/limit 1/)
    expect((await user.post("/api/sessions", { slug: "shell-demo" })).json.sessionId).toBe(first.sessionId)
    await user.post(`/api/sessions/${first.sessionId}/delete`)
  })
})

describe("restarting the server", () => {
  it("picks running sessions back up, with their terminals and proxy routes", async () => {
    await app.restart()
    expect(await statusOf(admin, shell.sessionId)).toBe("running")
    expect((await admin.get(`/api/sessions/${echo.sessionId}`)).json).toMatchObject({ status: "running", services: ["echo"], primary: "echo" })
    const t = await admin.terminal(shell.sessionId, { input: "echo back-$((3*3))\n", expected: "back-9" })
    expect(t.output).toContain("back-9")
    expect((await app.proxy(proxyHost(echo, "echo", 8443), "/headers")).json.scheme).toBe("https")
  })

  it("sees a session whose containers were paused meanwhile as suspended, and resumes it on attach", async () => {
    docker("compose", "-p", `demoer-${shell.sessionId}`, "pause")
    await app.restart()
    expect(await statusOf(admin, shell.sessionId)).toBe("suspended")
    const t = await admin.terminal(shell.sessionId, { input: "echo awake-$((5+5))\n", expected: "awake-10" })
    expect(t.output).toContain("awake-10")
    expect(await statusOf(admin, shell.sessionId)).toBe("running")
  })

  it("drops a session whose containers are gone, and removes a project it has no record of", async () => {
    const orphan = `demoer-${randomUUID()}`
    dockerWithInput("services:\n  stray:\n    image: alpine:3.21\n    command: sleep 3600\n", "compose", "-p", orphan, "-f", "-", "up", "-d")
    expect(sessionProjects()).toContain(orphan)
    const lost = (await launch(admin, "authored")).ready
    docker("compose", "-p", `demoer-${lost.sessionId}`, "down", "--volumes")

    await app.restart()
    expect((await admin.get(`/api/sessions/${lost.sessionId}`)).status).toBe(404)
    expect(sessionProjects()).not.toContain(orphan)
    expect(sessionProjects().sort()).toEqual([`demoer-${shell.sessionId}`, `demoer-${echo.sessionId}`].sort())
  })
})

describe("idle sessions", () => {
  // The sweep runs once a minute, so each transition is seen within about a minute of becoming due.
  it("pauses an idle session, later stops it, and brings it back when a terminal attaches", async () => {
    await app.restart({ SESSION_IDLE_TIMEOUT_MINUTES: "0.05", SESSION_STOP_TIMEOUT_MINUTES: "0.1" })

    await waitFor("the idle session to be paused", async () => (await statusOf(admin, echo.sessionId)) === "suspended", 90_000)
    const paused = await app.proxy(proxyHost(echo, "echo", 8080), "/")
    expect(paused.status).toBe(503)
    expect((await admin.get(`/api/sessions/${echo.sessionId}/containers`)).json.health).toBe("suspended")

    await waitFor("the paused session to be stopped", async () => (await statusOf(admin, echo.sessionId)) === "stopped", 90_000)
    expect((await admin.get(`/api/sessions/${echo.sessionId}/containers`)).json.health).toBe("down")

    // A stop and start gives the containers new host ports, so the proxy must look them up again.
    const t = await admin.terminal(echo.sessionId, { input: "echo resumed-$((4+4))\n", expected: "resumed-8" })
    expect(t.output).toContain("resumed-8")
    expect(await statusOf(admin, echo.sessionId)).toBe("running")
    const res = await waitFor("the service to answer again", async () => {
      const r = await app.proxy(proxyHost(echo, "echo", 8080), "/headers")
      return r.status === 200 && r
    })
    expect(res.json.scheme).toBe("http")

    const events = (await admin.get("/api/events")).json.events.map((e: { type: string }) => e.type)
    expect(events).toEqual(expect.arrayContaining(["tutorial.pause", "tutorial.stop", "tutorial.resume"]))
  }, 400_000)
})

describe("stopping", () => {
  it("removes the containers, networks and volumes of a deleted session", async () => {
    for (const id of [shell.sessionId, echo.sessionId]) {
      expect((await admin.post(`/api/sessions/${id}/delete`)).status).toBe(200)
    }
    expect(sessionProjects()).toEqual([])
    expect(docker("volume", "ls", "-q", "--filter", "label=com.docker.compose.project").split("\n").filter((v) => v.startsWith("demoer-"))).toEqual([])
    expect(docker("network", "ls", "-q", "--filter", `label=com.docker.compose.project=demoer-${shell.sessionId}`)).toBe("")
    expect((await admin.get("/api/sessions/mine")).json).toEqual([])
  })
})
