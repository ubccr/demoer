import { type CookieJar, headEnd, parseHead } from "./guest-http";
import type { Kernel } from "./machine";

/** Messages between public/_demoer/ws-shim.js and guestWebSocket, over the shim's MessagePort. */
type ShimMessage =
  | { type: "open"; protocol: string }
  | { type: "message"; data: string | ArrayBuffer }
  | { type: "send"; data: string | ArrayBuffer }
  | { type: "close"; code: number; reason?: string; error?: boolean; wasClean?: boolean };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function concat(a: Uint8Array, b: Uint8Array) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** Carries one page WebSocket (the far end of port is public/_demoer/ws-shim.js) to a server in the guest, acting as the WebSocket client. */
export async function guestWebSocket(
  vm: Kernel,
  guestPort: number,
  { path, protocols = [] }: { path: string; protocols?: string[] },
  port: MessagePort,
  jar: CookieJar,
) {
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
  let head = `GET ${path} HTTP/1.1\r\nHost: localhost:${guestPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n`;
  if (protocols.length) head += `Sec-WebSocket-Protocol: ${protocols.join(", ")}\r\n`;
  const cookie = jar.header();
  if (cookie) head += `Cookie: ${cookie}\r\n`;
  await writer.write(encoder.encode(`${head}\r\n`));

  let buf = new Uint8Array(0);
  let end;
  while ((end = headEnd(buf)) < 0) {
    const { value, done } = await reader.read();
    if (done) {
      post({ type: "close", code: 1006, error: true, reason: "the guest closed the connection during the handshake" });
      return;
    }
    buf = concat(buf, value);
  }
  const { status, statusText, headers } = parseHead(buf.subarray(0, end));
  for (const [name, value] of headers) if (name === "set-cookie") jar.store(value);
  if (status !== 101) {
    post({ type: "close", code: 1006, error: true, reason: `${status} ${statusText}` });
    await writer.close().catch(() => {});
    return;
  }
  buf = buf.slice(end + 4);
  post({ type: "open", protocol: headers.find(([n]) => n === "sec-websocket-protocol")?.[1] ?? "" });

  // A client must mask every frame it sends (RFC 6455, section 5.3).
  const sendFrame = (opcode: number, payload: Uint8Array) => {
    const len = payload.length;
    const lenBytes = len < 126 ? [len] : len < 65536 ? [126, len >> 8, len & 255] : [127, 0, 0, 0, 0, (len >>> 24) & 255, (len >> 16) & 255, (len >> 8) & 255, len & 255];
    const mask = crypto.getRandomValues(new Uint8Array(4));
    const frame = new Uint8Array(1 + lenBytes.length + 4 + len);
    frame[0] = 0x80 | opcode;
    frame.set(lenBytes, 1);
    frame[1] |= 0x80;
    const start = 1 + lenBytes.length;
    frame.set(mask, start);
    for (let i = 0; i < len; i++) frame[start + 4 + i] = payload[i] ^ mask[i & 3];
    return writer.write(frame).catch(() => {});
  };

  let closing = false;
  port.onmessage = ({ data: msg }: MessageEvent<ShimMessage>) => {
    if (msg.type === "send") {
      const text = typeof msg.data === "string";
      sendFrame(text ? 1 : 2, typeof msg.data === "string" ? encoder.encode(msg.data) : new Uint8Array(msg.data));
    } else if (msg.type === "close" && !closing) {
      closing = true;
      sendFrame(8, concat(new Uint8Array([msg.code >> 8, msg.code & 255]), encoder.encode(msg.reason ?? "")));
    }
  };

  let message: Uint8Array<ArrayBuffer> | null = null;
  let messageOpcode = 0;
  for (;;) {
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const fin = buf[0] & 0x80;
      const masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f;
      let pos = 2;
      if (len === 126) {
        if (buf.length < 4) break;
        len = (buf[2] << 8) | buf[3];
        pos = 4;
      } else if (len === 127) {
        if (buf.length < 10) break;
        len = buf[6] * 2 ** 24 + (buf[7] << 16) + (buf[8] << 8) + buf[9];
        pos = 10;
      }
      const start = pos + (masked ? 4 : 0);
      if (buf.length < start + len) break;
      const payload = buf.slice(start, start + len);
      if (masked) for (let i = 0; i < len; i++) payload[i] ^= buf[pos + (i & 3)];
      buf = buf.slice(start + len);

      if (opcode === 8) {
        const code = payload.length >= 2 ? (payload[0] << 8) | payload[1] : 1005;
        if (!closing) await sendFrame(8, payload.subarray(0, 2));
        post({ type: "close", code, reason: decoder.decode(payload.subarray(2)), wasClean: true });
        await writer.close().catch(() => {});
        return;
      }
      if (opcode === 9) {
        sendFrame(10, payload);
        continue;
      }
      if (opcode === 10) continue;
      if (opcode !== 0) {
        messageOpcode = opcode;
        message = payload;
      } else if (message) {
        message = concat(message, payload);
      }
      if (fin && message) {
        const data = messageOpcode === 1 ? decoder.decode(message) : message.buffer;
        post({ type: "message", data }, typeof data === "string" ? [] : [data]);
        message = null;
      }
    }
    const { value, done } = await reader.read();
    if (done) {
      post({ type: "close", code: 1006, error: !closing });
      return;
    }
    buf = concat(buf, value);
  }
}
