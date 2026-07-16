import { useEffect, useRef } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import Color from "colorjs.io";
import { useTheme } from "./theme-provider";

export type TerminalConnState = "connecting" | "open" | "closed";

interface TerminalProps {
  sessionId?: string;
  service?: string;
  // When set, attaches a raw exec shell to this container (admin status page)
  // instead of the tutorial session terminal. Takes precedence over sessionId.
  containerId?: string;
  onStatus?: (status: TerminalConnState) => void;
}

function getCssColor(varName: string): string {
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue(varName)
    .trim();
  let color = new Color(raw);
  return color.to("lch").toString();
}

export function Terminal({
  sessionId,
  service,
  containerId,
  onStatus,
}: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // Kept in a ref so a changing callback identity doesn't reconnect the socket.
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  const rootElement = document.documentElement;

  const term = new XTerm({
    cursorBlink: true,
    fontFamily: '"Cascadia Code", "Fira Code", "JetBrains Mono", monospace',
    fontSize: 14,
    lineHeight: 1.4,
    theme: {
      background: getCssColor("--background"),
      foreground: getCssColor("--foreground"),
      cursor: getCssColor("--primary"),
      selectionBackground: getCssColor("--accent"),
    },
  });

  // update terminal colors on theme switch
  const observer = new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      if (mutation.attributeName === "class") {
        term.options.theme = {
          background: getCssColor("--background"),
          foreground: getCssColor("--foreground"),
          cursor: getCssColor("--primary"),
          selectionBackground: getCssColor("--accent"),
        };
      }
    });
  });
  observer.observe(rootElement, { attributes: true });

  useEffect(() => {
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon());
    term.open(containerRef.current!);
    const el = containerRef.current!;
    let disposed = false;

    // `clear` erases the visible screen but leaves the scrollback, so old output
    // stays scrolled above. Detect a full-screen erase and also drop the
    // scrollback for a true clean slate. The sequence varies by `clear` impl:
    //   - ncurses: CSI 2 J (erase whole display)
    //   - busybox: "\e[H\e[J" — cursor home, then CSI 0 J (erase below) from the
    //     top-left, which clears the whole screen
    // So treat mode 2, or mode 0 issued from the home position, as a full clear.
    // Only on the normal buffer — full-screen apps (vim, less, …) repaint on the
    // alternate buffer (no scrollback). We return false so xterm still erases.
    const clearHandler = term.parser.registerCsiHandler({ final: "J" }, (params) => {
      const mode = typeof params[0] === "number" ? params[0] : 0;
      const buf = term.buffer.active;
      const clearsWholeScreen =
        mode === 2 || (mode === 0 && buf.cursorX === 0 && buf.cursorY === 0);
      if (clearsWholeScreen && buf.type === "normal") {
        queueMicrotask(() => {
          if (!disposed) term.clear();
        });
      }
      return false;
    });

    // Connect directly to backend WebSocket
    const backendHost = import.meta.env.DEV
      ? import.meta.env.VITE_BACKEND_HOST || "localhost:3001"
      : window.location.host;
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    let wsUrl: string;
    if (containerId) {
      wsUrl = `${protocol}//${backendHost}/ws/container-exec?container=${encodeURIComponent(containerId)}`;
    } else {
      wsUrl = `${protocol}//${backendHost}/ws/session?id=${encodeURIComponent(sessionId ?? "")}`;
      if (service) wsUrl += `&service=${encodeURIComponent(service)}`;
    }
    const ws = new WebSocket(wsUrl);
    ws.binaryType = "arraybuffer";
    onStatusRef.current?.("connecting");

    // Fit to the container and tell the PTY the new size. The column count
    // depends on the measured character width, so this must run with the real
    // monospace font loaded (see fonts.ready below) — otherwise xterm measures
    // a narrower fallback glyph, computes too many columns, and the shell emits
    // lines wider than the viewport that get clipped instead of wrapped.
    const fitAndResize = () => {
      if (disposed) return;
      if (el.offsetWidth === 0 || el.offsetHeight === 0) return;
      fitAddon.fit();
      if (ws.readyState === WebSocket.OPEN) {
        const { cols, rows } = term;
        ws.send(JSON.stringify({ type: "resize", cols, rows }));
      }
    };

    fitAndResize();
    // Refit once the custom terminal font finishes loading; the initial fit may
    // have measured a fallback font and chosen the wrong column count.
    document.fonts.ready.then(fitAndResize);

    ws.onopen = () => {
      if (!disposed) onStatusRef.current?.("open");
      // Re-fit on connect: the size measured at mount may predate the font load,
      // and the PTY needs the authoritative dimensions before output starts.
      fitAndResize();
    };

    ws.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(e.data));
      } else {
        term.write(e.data as string);
      }
    };

    ws.onclose = () => {
      if (!disposed) onStatusRef.current?.("closed");
      term.writeln("\r\n\x1b[90m[session ended]\x1b[0m");
    };

    ws.onerror = () => {
      term.writeln("\r\n\x1b[31m[connection error]\x1b[0m");
    };

    // Prevent browser/parent components from stealing Tab key
    term.attachCustomKeyEventHandler((event) => {
      if (event.key === "Tab") {
        event.preventDefault();
        return true;
      }
      return true;
    });

    term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    });

    const observer = new ResizeObserver(() => fitAndResize());
    observer.observe(el);

    return () => {
      // Suppress status callbacks during teardown so onclose doesn't call
      // setState on an unmounting parent.
      disposed = true;
      clearHandler.dispose();
      ws.close();
      term.dispose();
      observer.disconnect();
    };
  }, [sessionId, containerId]);

  return <div ref={containerRef} className="h-full w-full overflow-hidden" />;
}
