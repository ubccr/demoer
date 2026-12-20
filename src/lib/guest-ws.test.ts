import { describe, expect, test } from "bun:test";
import { encodeFrame, encodeHandshake, OP, WebSocketReader } from "./guest-ws";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MASK = new Uint8Array([1, 2, 3, 4]);

/** A frame as a server sends it (RFC 6455, section 5.2): unmasked unless a mask is given. */
function serverFrame(opcode: number, payload: Uint8Array | string, { fin = true, mask }: { fin?: boolean; mask?: Uint8Array } = {}) {
  const data = typeof payload === "string" ? encoder.encode(payload) : payload;
  const len = data.length;
  const head = len < 126 ? [len] : len < 65536 ? [126, len >> 8, len & 255] : [127, 0, 0, 0, 0, (len >>> 24) & 255, (len >> 16) & 255, (len >> 8) & 255, len & 255];
  const out = new Uint8Array(1 + head.length + (mask ? 4 : 0) + len);
  out[0] = (fin ? 0x80 : 0) | opcode;
  out.set(head, 1);
  if (mask) {
    out[1] |= 0x80;
    out.set(mask, 1 + head.length);
  }
  const start = 1 + head.length + (mask ? 4 : 0);
  for (let i = 0; i < len; i++) out[start + i] = mask ? data[i] ^ mask[i & 3] : data[i];
  return out;
}

const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

describe("encodeFrame", () => {
  test("masks the payload and sets FIN, the opcode and the mask bit", () => {
    const frame = encodeFrame(OP.text, encoder.encode("Hi"), MASK);
    expect([...frame]).toEqual([0x81, 0x82, 1, 2, 3, 4, "H".charCodeAt(0) ^ 1, "i".charCodeAt(0) ^ 2]);
  });

  test("uses the 7-bit, 16-bit and 64-bit length forms at their limits", () => {
    const lengthOf = (len: number) => {
      const frame = encodeFrame(OP.binary, new Uint8Array(len), MASK);
      return [frame[1] & 0x7f, frame.length];
    };
    expect(lengthOf(125)).toEqual([125, 2 + 4 + 125]);
    expect(lengthOf(126)).toEqual([126, 4 + 4 + 126]);
    expect(lengthOf(65535)).toEqual([126, 4 + 4 + 65535]);
    expect(lengthOf(65536)).toEqual([127, 10 + 4 + 65536]);
  });

  test("reads back through WebSocketReader, which unmasks", () => {
    for (const len of [0, 1, 125, 126, 65535, 65536, 70000]) {
      const payload = Uint8Array.from({ length: len }, (_, i) => i % 251);
      const [event] = new WebSocketReader().push(encodeFrame(OP.binary, payload));
      expect(event.type).toBe("binary");
      expect(event.type === "binary" && Buffer.from(event.data).equals(Buffer.from(payload))).toBe(true);
    }
  });
});

describe("WebSocketReader", () => {
  test("reads text and binary messages", () => {
    const events = new WebSocketReader().push(join(serverFrame(OP.text, "héllo"), serverFrame(OP.binary, new Uint8Array([1, 2, 3]))));
    expect(events).toEqual([
      { type: "text", data: "héllo" },
      { type: "binary", data: new Uint8Array([1, 2, 3]) },
    ]);
  });

  test("gives the same messages however the bytes are split", () => {
    const stream = join(serverFrame(OP.text, "a".repeat(300)), serverFrame(OP.text, "frag", { fin: false }), serverFrame(OP.continuation, "ment"), serverFrame(OP.binary, new Uint8Array(70000)));
    for (const size of [1, 3, 64, 1000]) {
      const reader = new WebSocketReader();
      const events = [];
      for (let i = 0; i < stream.length; i += size) events.push(...reader.push(stream.subarray(i, i + size)));
      expect(events.map((e) => (e.type === "text" ? e.data : e.type === "binary" ? e.data.length : e.type))).toEqual(["a".repeat(300), "fragment", 70000]);
    }
  });

  test("joins fragments before decoding, so a character split between them survives", () => {
    const euro = encoder.encode("€");
    const events = new WebSocketReader().push(join(serverFrame(OP.text, euro.subarray(0, 1), { fin: false }), serverFrame(OP.continuation, euro.subarray(1))));
    expect(events).toEqual([{ type: "text", data: "€" }]);
  });

  test("passes on a ping in the middle of a fragmented message", () => {
    const events = new WebSocketReader().push(join(serverFrame(OP.text, "one ", { fin: false }), serverFrame(OP.ping, "are you there"), serverFrame(OP.continuation, "two")));
    expect(events.map((e) => e.type)).toEqual(["ping", "text"]);
    expect(events[0].type === "ping" && decoder.decode(events[0].payload)).toBe("are you there");
    expect(events[1]).toEqual({ type: "text", data: "one two" });
  });

  test("reads the close code and reason, or 1005 without them", () => {
    const close = new WebSocketReader().push(serverFrame(OP.close, join(new Uint8Array([0x03, 0xe8]), encoder.encode("bye"))));
    expect(close).toMatchObject([{ type: "close", code: 1000, reason: "bye" }]);
    expect(new WebSocketReader().push(serverFrame(OP.close, new Uint8Array(0)))).toMatchObject([{ type: "close", code: 1005, reason: "" }]);
  });

  test("unmasks a masked frame, which a server should not send but may", () => {
    expect(new WebSocketReader().push(serverFrame(OP.text, "masked", { mask: MASK }))).toEqual([{ type: "text", data: "masked" }]);
  });

  test("ignores a continuation with no message to continue, and pongs", () => {
    expect(new WebSocketReader().push(join(serverFrame(OP.continuation, "stray"), serverFrame(OP.pong, "")))).toEqual([{ type: "pong" }]);
  });
});

test("encodeHandshake sends the Origin and Host the app expects, and the cookies", () => {
  const head = decoder.decode(encodeHandshake(8888, { path: "/socket?x=1", protocols: ["chat", "v2"], cookie: "a=1; b=2" }, "a2V5"));
  expect(head).toBe(
    "GET /socket?x=1 HTTP/1.1\r\nHost: localhost:8888\r\nOrigin: http://localhost:8888\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: a2V5\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: chat, v2\r\nCookie: a=1; b=2\r\n\r\n",
  );
});
