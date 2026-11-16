import { useEffect, useRef } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import Color from "colorjs.io";
import { WS_CONTAINER_DEAD } from "@/types";
import { useTheme } from "./theme-provider";

export type TerminalConnState =
  | "connecting"
  | "open"
  | "reconnecting"
  // The backend ended this terminal on purpose: the shell exited or it was closed elsewhere.
  | "ended"
  // The container is not running (exited or crash-looping). Not a network problem.
  | "dead"
  // Gave up reconnecting; the shell may still be alive on the server.
  | "closed";

const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 10_000;
const RECONNECT_MAX_ATTEMPTS = 10;

interface TerminalProps {
  sessionId?: string;
  service?: string;
  // Stable across reconnects and reloads: the backend keeps the exec alive under this id. Defaults server-side to the service name.
  termId?: string;
  // Attaches a raw exec shell to this container instead of the session terminal. Takes precedence over sessionId.
  containerId?: string;
  // Read once at mount.
  autoFocus?: boolean;
  onStatus?: (status: TerminalConnState) => void;
}

// Control frames arrive as JSON strings; terminal output is always binary.
type ControlFrame = { type: "replay"; state: "start" | "end" };

function parseControlFrame(data: string): ControlFrame | null {
  try {
    const parsed = JSON.parse(data) as Partial<ControlFrame>;
    return parsed && parsed.type === "replay"
      ? (parsed as ControlFrame)
      : null;
  } catch {
    // Not JSON, so it's terminal output after all.
    return null;
  }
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
    // True while the server's replay is being parsed: nothing the emulator emits then belongs on the wire.
    let replaying = false;

    // `clear` leaves the scrollback, so on a full-screen erase (CSI 2 J, or busybox's CSI 0 J from the home position) on the normal buffer, drop it too. Never during a replay: the trim runs after later chunks were parsed and would eat the output after the clear.
    const clearHandler = term.parser.registerCsiHandler({ final: "J" }, (params) => {
      if (replaying) return false;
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
    // Reassigned on every reconnect; the xterm instance is kept.
    let ws: WebSocket | null = null;
    let attempts = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    // Set once the server reports the container down. Nothing may reconnect after that, including the visibility and online handlers, which would wipe the message.
    let dead = false;

    // Must run with the real monospace font loaded: with a fallback glyph xterm computes too many columns and long lines are clipped.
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
      // Jitter so many terminals do not retry in lockstep after a server restart.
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
      replaying = false;
      const reconnecting = attempts > 0;
      onStatusRef.current?.(reconnecting ? "reconnecting" : "connecting");

      const sock = new WebSocket(baseUrl);
      sock.binaryType = "arraybuffer";
      ws = sock;

      sock.onopen = () => {
        if (disposed) return;
        // The server replays its whole buffer on attach, so reset first. RIS in-band, not term.reset(): reset() does not clear pending input or the parser, so bytes from the dropped socket would corrupt the replay.
        term.write("\x1bc");
        onStatusRef.current?.("open");
        attempts = 0;
        // Re-fit on connect: the size measured at mount may predate the font load.
        fitAndResize();
      };

      sock.onmessage = (e) => {
        if (e.data instanceof ArrayBuffer) {
          term.write(new Uint8Array(e.data));
          return;
        }
        // Terminal output always arrives binary, so a string is a control frame.
        const frame = parseControlFrame(e.data as string);
        if (!frame) {
          term.write(e.data as string);
          return;
        }
        if (frame.type === "replay") {
          if (frame.state === "start") {
            replaying = true;
            return;
          }
          // xterm parses writes asynchronously, so an empty write queues behind the replay's device-query answers and unmutes after them.
          term.write("", () => {
            replaying = false;
          });
        }
      };

      sock.onclose = (e) => {
        if (disposed || ws !== sock) return;
        ws = null;
        // A socket dropped mid-replay never sends its end frame; without this the terminal would stay muted for good.
        replaying = false;
        // Retrying is pointless until the compose file is fixed, so print the reason in the terminal.
        if (e.code === WS_CONTAINER_DEAD) {
          dead = true;
          term.write(
            `\r\n\x1b[1;31m${e.reason || "This container is not running."}\x1b[0m\r\n` +
              `\x1b[2mIt exited instead of starting up. Check the compose file for this\r\n` +
              `service, then reset the tutorial to try again.\x1b[0m\r\n`,
          );
          onStatusRef.current?.("dead");
          return;
        }
        // 1000 means the backend ended this terminal on purpose. Anything else (1006, 1011, a reaped heartbeat) is a failure the shell probably outlived, so retry.
        if (e.code === 1000) {
          onStatusRef.current?.("ended");
          return;
        }
        scheduleReconnect();
      };

      // onclose always follows onerror, so let it do the messaging and retrying.
      sock.onerror = () => {};
    }

    // Attach only once the terminal has a font-measured size, and fit before connecting: the server replays everything on attach, and resizing afterwards garbles full-screen apps. A hidden `keepMounted` tab has no size, so it waits until first shown.
    let started = false;
    let fontsReady = false;
    const startIfReady = () => {
      if (disposed || started) return;
      if (!fontsReady) return;
      if (el.offsetWidth === 0 || el.offsetHeight === 0) return;
      started = true;
      fitAndResize();
      connect();
    };

    document.fonts.ready.then(() => {
      fontsReady = true;
      startIfReady();
    });
    startIfReady();

    // Wake from sleep or regained connectivity: retry now instead of waiting out the backoff.
    const retryNow = () => {
      // `started` gates the first attach on a measurable size; don't jump it.
      if (disposed || dead || !started || ws || !navigator.onLine) return;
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
      // Drop what the emulator emits during a replay: it is almost all answers to replayed device queries.
      if (replaying) return;
      if (ws?.readyState === WebSocket.OPEN) ws.send(data);
    });

    // Also what opens a background tab's connection: a hidden panel reports no size until first shown.
    const observer = new ResizeObserver(() =>
      started ? fitAndResize() : startIfReady(),
    );
    observer.observe(el);

    return () => {
      // Suppress status callbacks during teardown so onclose doesn't call setState on an unmounting parent — and so it doesn't reconnect.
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
