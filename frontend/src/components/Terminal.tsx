import { useEffect, useRef } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import Color from "colorjs.io";
import { useTheme } from "./theme-provider";

export type TerminalConnState =
  | "connecting"
  | "open"
  | "reconnecting"
  // The backend ended this terminal on purpose — the shell exited, or it was
  // closed from elsewhere (another browser tab, a session teardown). Terminal.
  | "ended"
  // Gave up reconnecting after repeated failures. The shell may well still be
  // alive on the server; only this client stopped trying.
  | "closed";

// Reconnect backoff for unexpectedly dropped sockets. Starts fast (a blip is
// usually over in a second or two) and tops out so a long outage doesn't spin.
const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 10_000;
const RECONNECT_MAX_ATTEMPTS = 10;

interface TerminalProps {
  sessionId?: string;
  service?: string;
  // Stable id for this terminal across reconnects and reloads. The backend keeps
  // the exec alive keyed by it, so reattaching resumes the same shell rather than
  // spawning a new one. Defaults server-side to the service name.
  termId?: string;
  // When set, attaches a raw exec shell to this container (admin status page)
  // instead of the tutorial session terminal. Takes precedence over sessionId.
  containerId?: string;
  // Give the terminal keyboard focus on mount, so a freshly opened tab is ready
  // to type into without a click. Read once at mount.
  autoFocus?: boolean;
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
  termId,
  containerId,
  autoFocus,
  onStatus,
}: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // Kept in a ref so a changing callback identity doesn't reconnect the socket.
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  useEffect(() => {
    const theme = () => ({
      background: getCssColor("--background"),
      foreground: getCssColor("--foreground"),
      cursor: getCssColor("--primary"),
      selectionBackground: getCssColor("--accent"),
    });

    const term = new XTerm({
      cursorBlink: true,
      fontFamily: '"Cascadia Code", "Fira Code", "JetBrains Mono", monospace',
      fontSize: 14,
      lineHeight: 1.4,
      theme: theme(),
    });

    // Repaint the terminal colors when the app toggles light/dark.
    const themeObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.attributeName === "class") term.options.theme = theme();
      }
    });
    themeObserver.observe(document.documentElement, { attributes: true });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon());
    term.open(containerRef.current!);
    if (autoFocus) term.focus();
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
    let baseUrl: string;
    if (containerId) {
      baseUrl = `${protocol}//${backendHost}/ws/container-exec?container=${encodeURIComponent(containerId)}`;
    } else {
      baseUrl = `${protocol}//${backendHost}/ws/session?id=${encodeURIComponent(sessionId ?? "")}`;
      if (service) baseUrl += `&service=${encodeURIComponent(service)}`;
      if (termId) baseUrl += `&term=${encodeURIComponent(termId)}`;
    }
    // The live socket. Reassigned on every reconnect; the xterm instance is kept
    // across attempts, but its contents are not — see the reset in onopen.
    let ws: WebSocket | null = null;
    let attempts = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    // Fit to the container and tell the PTY the new size. The column count
    // depends on the measured character width, so this must run with the real
    // monospace font loaded (see fonts.ready below) — otherwise xterm measures
    // a narrower fallback glyph, computes too many columns, and the shell emits
    // lines wider than the viewport that get clipped instead of wrapped.
    const fitAndResize = () => {
      if (disposed) return;
      if (el.offsetWidth === 0 || el.offsetHeight === 0) return;
      fitAddon.fit();
      if (ws?.readyState === WebSocket.OPEN) {
        const { cols, rows } = term;
        ws.send(JSON.stringify({ type: "resize", cols, rows }));
      }
    };

    const scheduleReconnect = () => {
      if (disposed || retryTimer) return;
      if (attempts >= RECONNECT_MAX_ATTEMPTS) {
        onStatusRef.current?.("closed");
        return;
      }
      // Exponential backoff with jitter so many terminals in one page (and many
      // clients after a server restart) don't retry in lockstep.
      const delay = Math.min(
        RECONNECT_BASE_MS * 2 ** attempts,
        RECONNECT_MAX_MS,
      );
      attempts++;
      retryTimer = setTimeout(
        () => {
          retryTimer = null;
          connect();
        },
        delay + Math.random() * 250,
      );
    };

    function connect() {
      if (disposed) return;
      const reconnecting = attempts > 0;
      onStatusRef.current?.(reconnecting ? "reconnecting" : "connecting");

      const sock = new WebSocket(baseUrl);
      sock.binaryType = "arraybuffer";
      ws = sock;

      sock.onopen = () => {
        if (disposed) return;
        // The server replays its whole retained buffer on every attach, so wipe
        // the screen and scrollback first and rebuild from that. The server's
        // ring is the single source of truth for history; keeping our own copy
        // and asking for a delta means two counters that can drift apart.
        term.reset();
        onStatusRef.current?.("open");
        attempts = 0;
        // Re-fit on connect: the size measured at mount may predate the font
        // load, and the PTY needs authoritative dimensions before output starts.
        fitAndResize();
      };

      sock.onmessage = (e) => {
        if (e.data instanceof ArrayBuffer) term.write(new Uint8Array(e.data));
        else term.write(e.data as string);
      };

      sock.onclose = (e) => {
        if (disposed || ws !== sock) return;
        ws = null;
        // 1000 means the backend ended this terminal on purpose — the shell
        // exited, it was closed from another tab, or there was nothing to attach
        // to. Anything else (1006 abnormal, 1011 attach failure, a reaped
        // heartbeat) is a failure the shell probably outlived, so retry.
        if (e.code === 1000) {
          onStatusRef.current?.("ended");
          return;
        }
        scheduleReconnect();
      };

      // onclose always follows onerror, so let it do the messaging and retrying.
      sock.onerror = () => {};
    }

    connect();

    fitAndResize();
    // Refit once the custom terminal font finishes loading; the initial fit may
    // have measured a fallback font and chosen the wrong column count.
    document.fonts.ready.then(fitAndResize);

    // Coming back from sleep or regaining connectivity is a much better signal
    // than the backoff clock — retry immediately instead of waiting it out.
    const retryNow = () => {
      if (disposed || ws || !navigator.onLine) return;
      if (attempts >= RECONNECT_MAX_ATTEMPTS) return;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      connect();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") retryNow();
    };
    window.addEventListener("online", retryNow);
    document.addEventListener("visibilitychange", onVisible);

    // Prevent browser/parent components from stealing Tab key
    term.attachCustomKeyEventHandler((event) => {
      if (event.key === "Tab") {
        event.preventDefault();
        return true;
      }
      return true;
    });

    term.onData((data) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(data);
    });

    const observer = new ResizeObserver(() => fitAndResize());
    observer.observe(el);

    return () => {
      // Suppress status callbacks during teardown so onclose doesn't call
      // setState on an unmounting parent — and so it doesn't reconnect.
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener("online", retryNow);
      document.removeEventListener("visibilitychange", onVisible);
      clearHandler.dispose();
      ws?.close();
      term.dispose();
      observer.disconnect();
      themeObserver.disconnect();
    };
  }, [sessionId, containerId, termId]);

  return <div ref={containerRef} className="h-full w-full overflow-hidden" />;
}
