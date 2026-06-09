import { useEffect, useRef } from "react"
import { Terminal as XTerm } from "@xterm/xterm"
import { FitAddon } from "@xterm/addon-fit"
import { WebLinksAddon } from "@xterm/addon-web-links"
import "@xterm/xterm/css/xterm.css"

export type TerminalConnState = "connecting" | "open" | "closed"

interface TerminalProps {
  sessionId: string
  service?: string
  onStatus?: (status: TerminalConnState) => void
}

function getCssColor(varName: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim()
  if (!raw) return ""
  // oklch values need wrapping; hex/rgb values work as-is
  if (raw.startsWith("#") || raw.startsWith("rgb")) return raw
  return `oklch(${raw})`
}

export function Terminal({ sessionId, service, onStatus }: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  // Kept in a ref so a changing callback identity doesn't reconnect the socket.
  const onStatusRef = useRef(onStatus)
  onStatusRef.current = onStatus

  useEffect(() => {
    const bg = getCssColor("--background")
    const fg = getCssColor("--foreground")
    const cursor = getCssColor("--primary")
    const selection = getCssColor("--accent")

    const term = new XTerm({
      cursorBlink: true,
      fontFamily: '"Cascadia Code", "Fira Code", "JetBrains Mono", monospace',
      fontSize: 14,
      lineHeight: 1.4,
      theme: {
        background: bg || "#0d1117",
        foreground: fg || "#c9d1d9",
        cursor: cursor || "#58a6ff",
        selectionBackground: selection || "#264f78",
      },
    })

    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.loadAddon(new WebLinksAddon())
    term.open(containerRef.current!)
    const el = containerRef.current!
    let disposed = false

    // Connect directly to backend WebSocket
    const backendHost = import.meta.env.DEV ? (import.meta.env.VITE_BACKEND_HOST || "localhost:3001") : window.location.host
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:"
    let wsUrl = `${protocol}//${backendHost}/ws/session?id=${encodeURIComponent(sessionId)}`
    if (service) wsUrl += `&service=${encodeURIComponent(service)}`
    const ws = new WebSocket(wsUrl)
    ws.binaryType = "arraybuffer"
    onStatusRef.current?.("connecting")

    // Fit to the container and tell the PTY the new size. The column count
    // depends on the measured character width, so this must run with the real
    // monospace font loaded (see fonts.ready below) — otherwise xterm measures
    // a narrower fallback glyph, computes too many columns, and the shell emits
    // lines wider than the viewport that get clipped instead of wrapped.
    const fitAndResize = () => {
      if (disposed) return
      if (el.offsetWidth === 0 || el.offsetHeight === 0) return
      fitAddon.fit()
      if (ws.readyState === WebSocket.OPEN) {
        const { cols, rows } = term
        ws.send(JSON.stringify({ type: "resize", cols, rows }))
      }
    }

    fitAndResize()
    // Refit once the custom terminal font finishes loading; the initial fit may
    // have measured a fallback font and chosen the wrong column count.
    document.fonts.ready.then(fitAndResize)

    ws.onopen = () => {
      if (!disposed) onStatusRef.current?.("open")
      // Re-fit on connect: the size measured at mount may predate the font load,
      // and the PTY needs the authoritative dimensions before output starts.
      fitAndResize()
    }

    ws.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(e.data))
      } else {
        term.write(e.data as string)
      }
    }

    ws.onclose = () => {
      if (!disposed) onStatusRef.current?.("closed")
      term.writeln("\r\n\x1b[90m[session ended]\x1b[0m")
    }

    ws.onerror = () => {
      term.writeln("\r\n\x1b[31m[connection error]\x1b[0m")
    }

    // Prevent browser/parent components from stealing Tab key
    term.attachCustomKeyEventHandler((event) => {
      if (event.key === "Tab") {
        event.preventDefault()
        return true
      }
      return true
    })

    term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data)
    })

    const observer = new ResizeObserver(() => fitAndResize())
    observer.observe(el)

    return () => {
      // Suppress status callbacks during teardown so onclose doesn't call
      // setState on an unmounting parent.
      disposed = true
      ws.close()
      term.dispose()
      observer.disconnect()
    }
  }, [sessionId])

  return <div ref={containerRef} className="h-full w-full overflow-hidden" />
}
