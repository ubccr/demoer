import { describe, it, expect, beforeEach } from "vitest"
import { subscribeSessionEvents } from "./session-events"
import { FakeEventSource } from "@/test/fake-event-source"

describe("subscribeSessionEvents", () => {
  beforeEach(() => FakeEventSource.install())

  it("shares one stream between subscribers and routes events by name", () => {
    const sessions: string[] = []
    const terminals: string[] = []
    const offSessions = subscribeSessionEvents("sessions", (d) => sessions.push(d))
    const offTerminals = subscribeSessionEvents("terminals", (d) => terminals.push(d))
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(FakeEventSource.last.url).toBe("/api/sessions/events")

    FakeEventSource.last.emit("sessions", "changed")
    FakeEventSource.last.emit("terminals", "s1")
    expect(sessions).toEqual(["changed"])
    expect(terminals).toEqual(["s1"])

    offSessions()
    FakeEventSource.last.emit("sessions", "changed")
    expect(sessions).toEqual(["changed"])
    expect(FakeEventSource.last.readyState).toBe(FakeEventSource.OPEN)
    offTerminals()
  })

  it("closes the stream with the last subscriber and opens a new one afterwards", () => {
    const off = subscribeSessionEvents("sessions", () => {})
    const first = FakeEventSource.last
    off()
    expect(first.readyState).toBe(FakeEventSource.CLOSED)

    const offAgain = subscribeSessionEvents("sessions", () => {})
    expect(FakeEventSource.instances).toHaveLength(2)
    expect(FakeEventSource.last).not.toBe(first)
    offAgain()
  })
})
