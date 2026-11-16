import { useCallback, useEffect, useRef, useState } from "react"
import { apiFetch, apiPost } from "@/lib/api"
import { subscribeSessionEvents } from "@/lib/session-events"
import type { TerminalConnState } from "@/components/Terminal"
import type { SessionResponse } from "@/types"

// Base tabs (one per service) cannot be closed; extra tabs are user-added shells. The id keys the <Terminal> and names the server-side shell, so two shells into one service stay distinct.
export interface TermTab {
  id: string
  service: string
  label: string
  closable: boolean
}

// Reconnecting outranks open: with several terminals up, a dropped one is the thing worth surfacing. "dead" ranks under the live states, so with one shell working and another on a crashed service the label describes the working one. "closed" is last so one exited shell does not report the whole session as down.
const CONN_PRIORITY: TerminalConnState[] = ["reconnecting", "open", "connecting", "dead"]

/** `generation` changes when the session's containers were recreated, which invalidates every extra shell. */
export function useTerminalTabs(session: SessionResponse | null, generation: number, preferredService: string | undefined) {
  const sessionId = session?.sessionId
  const [extraTabs, setExtraTabs] = useState<TermTab[]>([])
  const [activeTab, setActiveTab] = useState<string>()
  // Set when the user adds a terminal; only that Terminal reads it, at mount.
  const [focusTabId, setFocusTabId] = useState<string>()
  const [connById, setConnById] = useState<Record<string, TerminalConnState>>({})

  const baseTabs: TermTab[] = (session?.services ?? []).map((s) => ({ id: s, service: s, label: s, closable: false }))
  const tabs = [...baseTabs, ...extraTabs]
  // Read by the server sync below, which must not be re-created on every render.
  const baseIds = useRef<string[]>([])
  baseIds.current = baseTabs.map((t) => t.id)
  // A tab is pruned only once the server has reported it: a new tab exists before its shell does, and a sync racing the WebSocket must not remove it.
  const confirmedIds = useRef(new Set<string>())

  useEffect(() => {
    setExtraTabs([])
    setConnById({})
    confirmedIds.current.clear()
  }, [sessionId, generation])

  const forget = useCallback((isGone: (id: string) => boolean) => {
    setExtraTabs((prev) => (prev.some((t) => isGone(t.id)) ? prev.filter((t) => !isGone(t.id)) : prev))
    // Also drop the status, so a departed terminal's last state does not keep dragging the connection label down.
    setConnById((prev) => {
      const next = Object.fromEntries(Object.entries(prev).filter(([id]) => !isGone(id)))
      return Object.keys(next).length === Object.keys(prev).length ? prev : next
    })
  }, [])

  // Shells outlive the WebSocket, so the server's list is the truth: adopt shells this client does not know and drop tabs whose shell is gone.
  const sync = useCallback(async () => {
    if (!sessionId) return
    const res = await apiFetch<{ terminals: { termId: string; service: string }[] }>(`/sessions/${sessionId}/terminals`)
    const live = new Set(res.terminals.map((t) => t.termId))
    for (const id of live) confirmedIds.current.add(id)
    const base = new Set(baseIds.current)

    forget((id) => !live.has(id) && !base.has(id) && confirmedIds.current.has(id))
    setExtraTabs((prev) => {
      const known = new Set([...base, ...prev.map((t) => t.id)])
      const adopted = res.terminals.filter((t) => !known.has(t.termId))
      if (adopted.length === 0) return prev
      const next = [...prev]
      for (const t of adopted) next.push({ id: t.termId, service: t.service, label: labelFor(next, t.service), closable: true })
      return next
    })
  }, [sessionId, forget])

  // Without the stream, a shell opened or closed in another browser tab would not show here until a reload.
  useEffect(() => {
    if (!sessionId) return
    const run = () => void sync().catch(() => { /* a missing list just means nothing to reconcile */ })
    run()
    return subscribeSessionEvents("terminals", (id) => {
      if (id === sessionId) run()
    })
  }, [sessionId, sync])

  // Derived every render so <Tabs> always has a defined value: undefined makes Base UI treat it as uncontrolled and select nothing.
  const selectedTab =
    activeTab && tabs.some((t) => t.id === activeTab)
      ? activeTab
      : preferredService && baseTabs.some((t) => t.id === preferredService)
        ? preferredService
        : baseTabs[0]?.id

  const addTab = (service: string) => {
    const id = crypto.randomUUID()
    setExtraTabs((prev) => [...prev, { id, service, label: labelFor(prev, service), closable: true }])
    setActiveTab(id)
    setFocusTabId(id)
  }

  // Closing a tab is deliberate, so the shell is ended on the server. Merely unmounting (navigating away) leaves it running to reattach to later.
  const closeTab = (id: string) => {
    forget((t) => t === id)
    if (sessionId) {
      apiPost(`/sessions/${sessionId}/terminals/${encodeURIComponent(id)}/close`).catch(() => {
        /* best-effort — it is removed when the session stops */
      })
    }
  }

  const reportStatus = (id: string) => (state: TerminalConnState) => {
    setConnById((prev) => ({ ...prev, [id]: state }))
    // An ended extra tab is removed; base tabs stay so the connection label can still report the state.
    if (state === "ended") forget((t) => t === id && !baseIds.current.includes(id))
  }

  const states = Object.values(connById)
  const connState: TerminalConnState | undefined =
    CONN_PRIORITY.find((s) => states.includes(s)) ?? (states.length > 0 ? "closed" : undefined)

  return { tabs, baseTabs, selectedTab, selectTab: setActiveTab, focusTabId, addTab, closeTab, reportStatus, connState }
}

// Numbered per service; the base tab is implicitly (1).
function labelFor(extraTabs: TermTab[], service: string): string {
  return `${service} (${extraTabs.filter((t) => t.service === service).length + 2})`
}
