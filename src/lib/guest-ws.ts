import { concat } from "./bytes";
import type { AppCookies } from "./cookies";
import { headEnd, parseHead } from "./guest-http";
import type { Kernel } from "./machine";
import { type Header, header, type ShimMessage, type WsOpen } from "./protocol";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const OP = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const;

/** A client frame (RFC 6455, section 5.2), which must be masked; mask is random unless given. */
export function encodeFrame(opcode: number, payload: Uint8Array, mask: Uint8Array = crypto.getRandomValues(new Uint8Array(4))) {
  const len = payload.length;
  const extended = len < 126 ? 0 : len < 65536 ? 2 : 8;
  const frame = new Uint8Array(2 + extended + 4 + len);
  const view = new DataView(frame.buffer);
  frame[0] = 0x80 | opcode;
  frame[1] = 0x80 | (extended === 0 ? len : extended === 2 ? 126 : 127);
  if (extended === 2) view.setUint16(2, len);
  if (extended === 8) view.setBigUint64(2, BigInt(len));
  const start = 2 + extended;
  frame.set(mask, start);
  for (let i = 0; i < len; i++) frame[start + 4 + i] = payload[i] ^ mask[i & 3];
  return frame;
}

export type WsEvent =
  | { type: "text"; data: string }
  | { type: "binary"; data: Uint8Array<ArrayBuffer> }
  | { type: "ping"; payload: Uint8Array }
  | { type: "pong" }
  | { type: "close"; code: number; reason: string; payload: Uint8Array };

/** Reads frames from a server as their bytes arrive, joining fragmented messages, with control frames passed on even in the middle of one. */
export class WebSocketReader {
  #buf: Uint8Array = new Uint8Array(0);
  #message: Uint8Array<ArrayBuffer>[] | null = null;
  #messageOpcode = 0;

  push(bytes: Uint8Array): WsEvent[] {
    let buf = concat(this.#buf, bytes);
    const events: WsEvent[] = [];
    while (buf.length >= 2) {
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let pos = 2;
      if (len === 126) {
        if (buf.length < 4) break;
        len = new DataView(buf.buffer, buf.byteOffset).getUint16(2);
        pos = 4;
      } else if (len === 127) {
        if (buf.length < 10) break;
        len = Number(new DataView(buf.buffer, buf.byteOffset).getBigUint64(2));
        pos = 10;
      }
      const start = pos + (masked ? 4 : 0);
      if (buf.length < start + len) break;
      const payload = buf.slice(start, start + len);
      if (masked) for (let i = 0; i < len; i++) payload[i] ^= buf[pos + (i & 3)];
      buf = buf.subarray(start + len);
      this.#frame(fin, opcode, payload, events);
    }
    this.#buf = buf.slice();
    return events;
  }

  #frame(fin: boolean, opcode: number, payload: Uint8Array<ArrayBuffer>, events: WsEvent[]) {
    if (opcode === OP.close) {
      const code = payload.length >= 2 ? (payload[0] << 8) | payload[1] : 1005;
      events.push({ type: "close", code, reason: decoder.decode(payload.subarray(2)), payload });
    } else if (opcode === OP.ping) {
      events.push({ type: "ping", payload });
    } else if (opcode === OP.pong) {
      events.push({ type: "pong" });
    } else if (opcode === OP.text || opcode === OP.binary || (opcode === OP.continuation && this.#message)) {
      if (opcode !== OP.continuation) {
        this.#message = [];
        this.#messageOpcode = opcode;
      }
      this.#message!.push(payload);
      if (!fin) return;
      const parts = this.#message!;
      this.#message = null;
      const data = parts.length === 1 ? parts[0] : (parts.reduce(concat, new Uint8Array(0)) as Uint8Array<ArrayBuffer>);
      // Decoded only once whole, since a character can be split between fragments.
      events.push(this.#messageOpcode === OP.text ? { type: "text", data: decoder.decode(data) } : { type: "binary", data });
    }
  }
}

/** The handshake request (RFC 6455, section 4.1), with the Origin the app expects for its own host. */
export function encodeHandshake(port: number, { path, protocols, cookie }: { path: string; protocols: string[]; cookie?: string }, key: string) {
  let head = `GET ${path} HTTP/1.1\r\nHost: localhost:${port}\r\nOrigin: http://localhost:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n`;
  if (protocols.length) head += `Sec-WebSocket-Protocol: ${protocols.join(", ")}\r\n`;
  if (cookie) head += `Cookie: ${cookie}\r\n`;
  return encoder.encode(`${head}\r\n`);
}

/** Carries one page WebSocket (the far end of port is public/_demoer/ws-shim.js) to a server in the guest, acting as the WebSocket client. */
export async function guestWebSocket(vm: Kernel, guestPort: number, open: WsOpen, port: MessagePort, cookies: AppCookies) {
  const post = (msg: ShimMessage, transfer: Transferable[] = []) => port.postMessage(msg, transfer);
  let sock;
  try {
    sock = await vm.connect(guestPort);
  } catch (err) {
    post({ type: "close", code: 1006, error: true, reason: err instanceof Error ? err.message : String(err) });
    return;
  }
  const writer = sock.writable.getWriter();
  const reader = sock.readable.getReader();
  const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  const pathname = new URL(open.path, "http://localhost").pathname;
  await writer.write(encodeHandshake(guestPort, { ...open, cookie: cookies.header(pathname) }, key));

  let buf: Uint8Array = new Uint8Array(0);
  let end;
  while ((end = headEnd(buf)) < 0) {
    const { value, done } = await reader.read();
    if (done) {
      post({ type: "close", code: 1006, error: true, reason: "the guest closed the connection during the handshake" });
      return;
    }
    buf = concat(buf, value);
  }
  let head: { status: number; statusText: string; headers: Header[] };
  try {
    head = parseHead(buf.subarray(0, end));
  } catch (err) {
    post({ type: "close", code: 1006, error: true, reason: (err as Error).message });
    sock.close();
    return;
  }
  cookies.apply(head.headers, pathname);
  if (head.status !== 101) {
    post({ type: "close", code: 1006, error: true, reason: `${head.status} ${head.statusText}` });
    sock.close();
    return;
  }
  post({ type: "open", protocol: header(head.headers, "sec-websocket-protocol") ?? "" });

  const send = (opcode: number, payload: Uint8Array) => writer.write(encodeFrame(opcode, payload)).catch(() => {});
  let closing = false;
  port.onmessage = ({ data: msg }: MessageEvent<ShimMessage>) => {
    if (msg.type === "send") {
      send(typeof msg.data === "string" ? OP.text : OP.binary, typeof msg.data === "string" ? encoder.encode(msg.data) : new Uint8Array(msg.data));
    } else if (msg.type === "close" && !closing) {
      closing = true;
      send(OP.close, concat(new Uint8Array([msg.code >> 8, msg.code & 255]), encoder.encode(msg.reason ?? "")));
    }
  };

  const ws = new WebSocketReader();
  let pending = buf.subarray(end + 4);
  for (;;) {
    for (const event of ws.push(pending)) {
      if (event.type === "close") {
        if (!closing) await send(OP.close, event.payload.subarray(0, 2));
        post({ type: "close", code: event.code, reason: event.reason, wasClean: true });
        sock.close();
        return;
      }
      if (event.type === "ping") send(OP.pong, event.payload);
      else if (event.type === "text") post({ type: "message", data: event.data });
      else if (event.type === "binary") post({ type: "message", data: event.data.buffer }, [event.data.buffer]);
    }
    const { value, done } = await reader.read();
    if (done) {
      post({ type: "close", code: 1006, error: !closing });
      return;
    }
    pending = value;
  }
}
