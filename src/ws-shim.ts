// The service worker adds this to the app's pages because it cannot intercept WebSockets: a socket to this origin goes over a MessagePort to the demo page, which speaks WebSocket to the guest (src/lib/guest-ws.ts).
import type { ShimMessage, WsOpen } from "./lib/protocol";

const NativeWebSocket = window.WebSocket;
const STATE = { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 } as const;

type Handler = ((event: Event) => unknown) | null;

class TunnelWebSocket extends EventTarget {
  readonly url!: string;
  readyState: number = STATE.CONNECTING;
  protocol = "";
  readonly extensions = "";
  readonly bufferedAmount = 0;
  binaryType: BinaryType = "blob";
  onopen: Handler = null;
  onmessage: Handler = null;
  onerror: Handler = null;
  onclose: Handler = null;
  readonly #port!: MessagePort;

  constructor(url: string | URL, protocols: string | string[] = []) {
    super();
    const target = new URL(url, location.href);
    const worker = navigator.serviceWorker?.controller;
    // biome-ignore lint/correctness/noConstructorReturn: a socket to another host, or on a page no service worker controls, has to be the browser's own, and a constructor that returns an object gives that object to its caller.
    if (target.host !== location.host || !worker) return new NativeWebSocket(url, protocols) as unknown as TunnelWebSocket;
    this.url = target.href.replace(/^http/, "ws");
    const { port1, port2 } = new MessageChannel();
    this.#port = port1;
    port1.onmessage = (event: MessageEvent<ShimMessage>) => this.#receive(event.data);
    worker.postMessage({ type: "ws-open", path: target.pathname + target.search, protocols: [protocols].flat() } satisfies WsOpen, [port2]);
  }

  #post(message: ShimMessage, transfer: Transferable[] = []) {
    this.#port.postMessage(message, transfer);
  }

  #fire(type: "open" | "message" | "error" | "close", event: Event) {
    this.dispatchEvent(event);
    this[`on${type}`]?.call(this, event);
  }

  #receive(message: ShimMessage) {
    if (message.type === "open") {
      this.readyState = STATE.OPEN;
      this.protocol = message.protocol;
      this.#fire("open", new Event("open"));
    } else if (message.type === "message") {
      const data = typeof message.data === "string" || this.binaryType === "arraybuffer" ? message.data : new Blob([message.data]);
      this.#fire("message", new MessageEvent("message", { data, origin: location.origin }));
    } else if (message.type === "close" && this.readyState !== STATE.CLOSED) {
      if (message.error) this.#fire("error", new Event("error"));
      this.readyState = STATE.CLOSED;
      this.#fire("close", new CloseEvent("close", { code: message.code, reason: message.reason ?? "", wasClean: !!message.wasClean }));
      this.#port.close();
    }
  }

  send(data: string | ArrayBuffer | Blob | ArrayBufferView<ArrayBuffer>) {
    if (this.readyState === STATE.CONNECTING) throw new DOMException("Still in CONNECTING state.", "InvalidStateError");
    if (this.readyState !== STATE.OPEN) return;
    if (data instanceof Blob) {
      data.arrayBuffer().then((buffer) => this.#post({ type: "send", data: buffer }, [buffer]));
      return;
    }
    this.#post({ type: "send", data: ArrayBuffer.isView(data) ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data });
  }

  close(code = 1000, reason = "") {
    if (this.readyState >= STATE.CLOSING) return;
    this.readyState = STATE.CLOSING;
    this.#post({ type: "close", code, reason });
  }
}

for (const [name, value] of Object.entries(STATE)) {
  Object.defineProperty(TunnelWebSocket, name, { value });
  Object.defineProperty(TunnelWebSocket.prototype, name, { value });
}

window.WebSocket = TunnelWebSocket as unknown as typeof WebSocket;
