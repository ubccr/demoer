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
  // The backend ended this terminal on purpose — the shell exited, or it was
  // closed from elsewhere (another browser tab, a session teardown). Terminal.
  | "ended"
  // The container this terminal attaches to is not running: it exited, or it is
  // in a crash loop. Terminal, and the author's problem rather than the
  // network's — a compose file that is missing a capability lands here.
  | "dead"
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

// Control frames the backend sends as JSON strings, alongside the binary
// terminal output. Currently only replay bracketing.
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
    // True while the server's replay is being parsed. Nothing the emulator
    // produces during that window belongs on the wire, and out-of-band buffer
    // surgery has to hold off too — see the replay frames in onmessage.
    let replaying = false;

    // `clear` erases the visible screen but leaves the scrollback, so old output
    // stays scrolled above. Detect a full-screen erase and also drop the
    // scrollback for a true clean slate. The sequence varies by `clear` impl:
    //   - ncurses: CSI 2 J (erase whole display)
    //   - busybox: "\e[H\e[J" — cursor home, then CSI 0 J (erase below) from the
    //     top-left, which clears the whole screen
    // So treat mode 2, or mode 0 issued from the home position, as a full clear.
    // Only on the normal buffer — full-screen apps (vim, less, …) repaint on the
    // alternate buffer (no scrollback). We return false so xterm still erases.
    // Never during a replay. The trim runs in a microtask, which cannot execute
    // until xterm's write loop yields — and that loop drains as many queued
    // chunks as it can fit in 12ms. Replayed history arrives as one burst, so a
    // `clear` from the middle of it would fire only after the chunks that
    // followed had already been parsed, and `term.clear()` keeps just the cursor
    // line. Skipping it leaves more scrollback than the live terminal had, which
    // is a cosmetic difference; running it eats the output after the clear.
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
    // Set once the server reports the container is down. It stays down until the
    // session is reset, which remounts this component — so nothing here should
    // reconnect, least of all the visibility and online handlers, which would
    // otherwise wipe the message the moment the learner switched tabs.
    let dead = false;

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
      replaying = false;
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
        //
        // RIS in-band rather than term.reset(): xterm's reset() is synchronous
        // and, in its own words, "does not clear input buffers and does not
        // reset the parser, thus the terminal will continue to apply pending
        // input data". Bytes still queued from the dropped socket would land on
        // top of the fresh replay, and a socket cut mid-escape-sequence would
        // leave the parser part-way through one — so the replay's opening bytes
        // get eaten as that sequence's parameters. Writing ESC c queues the
        // reset at the right point in the stream instead: after whatever the old
        // connection left pending, before the first replayed byte.
        term.write("\x1bc");
        onStatusRef.current?.("open");
        attempts = 0;
        // Re-fit on connect: the size measured at mount may predate the font
        // load, and the PTY needs authoritative dimensions before output starts.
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
          // xterm parses writes asynchronously, so the replay's device-query
          // answers are still to come even though its last byte has arrived.
          // An empty write queues behind them and unmutes once they're through.
          term.write("", () => {
            replaying = false;
          });
        }
      };

      sock.onclose = (e) => {
        if (disposed || ws !== sock) return;
        ws = null;
        // A socket dropped mid-replay never sends its end frame; without this
        // the terminal would stay muted for good.
        replaying = false;
        // The container is gone or never came up. Retrying is pointless — it
        // stays down until someone fixes the compose file and restarts the
        // session — so say what happened, in the terminal, where the learner is
        // already looking. Without this the only symptom is a socket that fails
        // to upgrade ten times and then stops with no message at all.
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

    // Attach only once the terminal has a real, font-measured size — and fit it
    // before connecting, never after.
    //
    // The server replays its entire buffer the instant we attach. Resizing after
    // that reflows output a full-screen app (vim, top, less) drew for the old
    // geometry, and the screen stays wrong until the app happens to repaint. A
    // background tab restored on reload is exactly that case: `keepMounted` puts
    // it in the DOM hidden, so it has no measurable size, the fit is skipped, and
    // the replay lands in a default 80x24 grid that gets reshaped the moment the
    // tab is first shown.
    //
    // Waiting costs nothing here: the shell is durable server-side and its whole
    // history is replayed whenever we do attach, so a tab that is never opened
    // has simply not missed anything.
    let started = false;
    let fontsReady = false;
    const startIfReady = () => {
      if (disposed || started) return;
      // The initial fit must measure the real monospace font, not a fallback.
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

    // Coming back from sleep or regaining connectivity is a much better signal
    // than the backoff clock — retry immediately instead of waiting it out.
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
      // Drop everything the emulator emits while the replay is being parsed.
      // Almost all of it is answers to the replayed device queries; a keystroke
      // caught in the window is a fair trade, since it would be aimed at a
      // screen that is still being rebuilt.
      if (replaying) return;
      if (ws?.readyState === WebSocket.OPEN) ws.send(data);
    });

    // Also the trigger that opens a background tab's connection: a hidden panel
    // reports no size, and this fires when it's first shown.
    const observer = new ResizeObserver(() =>
      started ? fitAndResize() : startIfReady(),
    );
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
