// The service worker adds this to the app's pages because it cannot intercept WebSockets: a socket to this origin goes over a MessagePort to the demo page, which speaks WebSocket to the guest (src/lib/guest-ws.ts).
(() => {
  const NativeWebSocket = window.WebSocket;
  const worker = navigator.serviceWorker;

  class TunnelWebSocket extends EventTarget {
    constructor(url, protocols) {
      super();
      const target = new URL(url, location.href);
      if (target.host !== location.host || !worker?.controller) return new NativeWebSocket(url, protocols);
      this.url = target.href.replace(/^http/, "ws");
      this.readyState = TunnelWebSocket.CONNECTING;
      this.protocol = "";
      this.extensions = "";
      this.bufferedAmount = 0;
      this.binaryType = "blob";
      this.onopen = this.onmessage = this.onerror = this.onclose = null;
      const { port1, port2 } = new MessageChannel();
      this._port = port1;
      port1.onmessage = (event) => this._receive(event.data);
      const list = protocols === undefined ? [] : [].concat(protocols);
      worker.controller.postMessage({ type: "ws-open", path: target.pathname + target.search, protocols: list }, [port2]);
    }

    _fire(event) {
      this.dispatchEvent(event);
      this[`on${event.type}`]?.call(this, event);
    }

    _receive(msg) {
      if (msg.type === "open") {
        this.readyState = TunnelWebSocket.OPEN;
        this.protocol = msg.protocol ?? "";
        this._fire(new Event("open"));
      } else if (msg.type === "message") {
        const data = typeof msg.data === "string" || this.binaryType === "arraybuffer" ? msg.data : new Blob([msg.data]);
        this._fire(new MessageEvent("message", { data, origin: location.origin }));
      } else if (msg.type === "close" && this.readyState !== TunnelWebSocket.CLOSED) {
        if (msg.error) this._fire(new Event("error"));
        this.readyState = TunnelWebSocket.CLOSED;
        this._fire(new CloseEvent("close", { code: msg.code ?? 1006, reason: msg.reason ?? "", wasClean: !!msg.wasClean }));
        this._port.close();
      }
    }

    send(data) {
      if (this.readyState === TunnelWebSocket.CONNECTING) throw new DOMException("Still in CONNECTING state.", "InvalidStateError");
      if (this.readyState !== TunnelWebSocket.OPEN) return;
      if (data instanceof Blob) {
        data.arrayBuffer().then((buf) => this._port.postMessage({ type: "send", data: buf }, [buf]));
        return;
      }
      if (ArrayBuffer.isView(data)) data = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      this._port.postMessage({ type: "send", data });
    }

    close(code = 1000, reason = "") {
      if (this.readyState >= TunnelWebSocket.CLOSING) return;
      this.readyState = TunnelWebSocket.CLOSING;
      this._port.postMessage({ type: "close", code, reason });
    }
  }

  for (const [name, value] of Object.entries({ CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })) {
    Object.defineProperty(TunnelWebSocket, name, { value });
    Object.defineProperty(TunnelWebSocket.prototype, name, { value });
  }
  window.WebSocket = TunnelWebSocket;
})();
