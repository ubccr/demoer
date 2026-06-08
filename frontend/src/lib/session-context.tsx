import { createContext, useContext, useState, useCallback } from "react"
import type { ExposedPort, ProxyConfig } from "@/types"

interface ActiveSession {
  slug: string
  sessionId: string
  exposedPorts: ExposedPort[]
  proxyConfig: ProxyConfig | undefined
}

interface SessionContextValue {
  activeSession: ActiveSession | null
  setActiveSession: (session: ActiveSession | null) => void
}

const SessionContext = createContext<SessionContextValue>({
  activeSession: null,
  setActiveSession: () => {},
})

// Persisted in sessionStorage so the active tutorial stays in the sidebar
// across in-app navigation and tab reloads (cleared when the tab closes).
const STORAGE_KEY = "demoer.activeSession"

function loadStoredSession(): ActiveSession | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as ActiveSession) : null
  } catch {
    return null
  }
}

/** Clear the persisted active session. Call from any sign-out path. */
export function clearStoredActiveSession() {
  try {
    sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    /* storage unavailable — nothing to clear */
  }
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [activeSession, setActiveSessionState] = useState<ActiveSession | null>(loadStoredSession)
  const setActiveSession = useCallback((session: ActiveSession | null) => {
    setActiveSessionState(session)
    try {
      if (session) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session))
      else sessionStorage.removeItem(STORAGE_KEY)
    } catch {
      /* storage unavailable — fall back to in-memory only */
    }
  }, [])

  return (
    <SessionContext value={{ activeSession, setActiveSession }}>
      {children}
    </SessionContext>
  )
}

export function useActiveSession() {
  return useContext(SessionContext)
}
