import { describe, expect, test } from "bun:test";
import { ChunkedDecoder, encodeRequest, headEnd, parseHead, type ResponseEvent, ResponseParser } from "./guest-http";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const bytes = (text: string) => encoder.encode(text);

/** Feeds input to a parser in pieces of size bytes, as a socket might deliver them. */
function pieces(input: Uint8Array, size: number) {
  const out: Uint8Array[] = [];
  for (let i = 0; i < input.length; i += size) out.push(input.subarray(i, i + size));
  return out;
}

/** The head, the body as text and whether it ended, from a response fed in pieces of size bytes. */
function parse(response: string, { method = "GET", size = Infinity, close = true } = {}) {
  const parser = new ResponseParser(method);
  const events: ResponseEvent[] = [];
  for (const piece of pieces(bytes(response), size)) events.push(...parser.push(piece));
  if (close && !parser.done) events.push(...parser.finish());
  const head = events.find((e) => e.type === "head");
  const body = events.flatMap((e) => (e.type === "data" ? [decoder.decode(e.chunk, { stream: true })] : [])).join("");
  return { head, body, ended: events.at(-1)?.type === "end", events };
}

describe("encodeRequest", () => {
  test("writes Host, Connection and Content-Length itself, after the caller's headers", () => {
    const request = encodeRequest(8080, {
      method: "POST",
      path: "/api?q=1",
      headers: [
        ["content-type", "application/json"],
        ["Host", "evil"],
        ["connection", "keep-alive"],
        ["Content-Length", "999"],
        ["x-csrf-token", "abc"],
      ],
      body: bytes('{"a":1}').buffer as ArrayBuffer,
    });
    expect(decoder.decode(request)).toBe(
      'POST /api?q=1 HTTP/1.1\r\nHost: localhost:8080\r\nConnection: close\r\ncontent-type: application/json\r\nx-csrf-token: abc\r\nContent-Length: 7\r\n\r\n{"a":1}',
    );
  });

  test("leaves Content-Length out without a body", () => {
    expect(decoder.decode(encodeRequest(80, { method: "GET", path: "/" }))).toBe("GET / HTTP/1.1\r\nHost: localhost:80\r\nConnection: close\r\n\r\n");
  });
});

describe("parseHead", () => {
  test("reads the status and lower-cases header names, keeping repeated headers", () => {
    const head = parseHead(bytes("HTTP/1.1 302 Found\r\nLocation: /x\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\nX-Empty:\r\n"));
    expect(head).toEqual({
      status: 302,
      statusText: "Found",
      headers: [
        ["location", "/x"],
        ["set-cookie", "a=1"],
        ["set-cookie", "b=2"],
        ["x-empty", ""],
      ],
    });
  });

  test("accepts a status line without a reason, and HTTP/1.0", () => {
    expect(parseHead(bytes("HTTP/1.0 204")).status).toBe(204);
    expect(parseHead(bytes("HTTP/1.1 200 ")).statusText).toBe("");
  });

  test("keeps colons in header values", () => {
    expect(parseHead(bytes("HTTP/1.1 200 OK\r\nLocation: http://localhost:80/a")).headers).toEqual([["location", "http://localhost:80/a"]]);
  });

  test("throws on something that is not HTTP", () => {
    expect(() => parseHead(bytes("SSH-2.0-OpenSSH_9.9"))).toThrow("malformed status line");
  });

  test("headEnd finds the blank line, or -1", () => {
    expect(headEnd(bytes("HTTP/1.1 200 OK\r\n\r\nbody"))).toBe(15);
    expect(headEnd(bytes("HTTP/1.1 200 OK\r\n\r"))).toBe(-1);
  });
});

describe("ChunkedDecoder", () => {
  const body = "4\r\nWiki\r\n7;ext=1\r\npedia i\r\nB\r\nn \r\nchunks.\r\n0\r\nExpires: never\r\n\r\n";

  test("decodes chunks, extensions and trailers", () => {
    const decoder2 = new ChunkedDecoder();
    const out = decoder2.push(bytes(body));
    expect(decoder.decode(Uint8Array.from(out.flatMap((c) => [...c])))).toBe("Wikipedia in \r\nchunks.");
    expect(decoder2.done).toBe(true);
  });

  test("gives the same bytes however the input is split", () => {
    for (const size of [1, 2, 3, 5, 8, 13]) {
      const chunked = new ChunkedDecoder();
      const out = pieces(bytes(body), size).flatMap((piece) => chunked.push(piece));
      expect(decoder.decode(Uint8Array.from(out.flatMap((c) => [...c])))).toBe("Wikipedia in \r\nchunks.");
      expect(chunked.done).toBe(true);
    }
  });

  test("accepts bare LF line ends", () => {
    const chunked = new ChunkedDecoder();
    const out = chunked.push(bytes("3\nabc\n0\n\n"));
    expect(decoder.decode(out[0])).toBe("abc");
    expect(chunked.done).toBe(true);
  });

  test("rejects a bad size or a missing line break", () => {
    expect(() => new ChunkedDecoder().push(bytes("zz\r\n"))).toThrow("bad chunk size");
    expect(() => new ChunkedDecoder().push(bytes("3\r\nabcX"))).toThrow("no line break after a chunk");
  });
});

describe("ResponseParser", () => {
  test("reads a Content-Length body and stops there, without waiting for the connection to close", () => {
    const { head, body, ended } = parse("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello, ignored", { close: false });
    expect(head).toMatchObject({ status: 200, statusText: "OK" });
    expect(body).toBe("hello");
    expect(ended).toBe(true);
  });

  test("reads a chunked body", () => {
    expect(parse("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n", { close: false })).toMatchObject({ body: "hello world", ended: true });
  });

  test("reads a body that runs until the connection closes", () => {
    const { body, ended } = parse("HTTP/1.1 200 OK\r\n\r\nstreamed until the end");
    expect([body, ended]).toEqual(["streamed until the end", true]);
  });

  test("gives the same response however the bytes are split", () => {
    const response = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nX-A: b\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n";
    for (const size of [1, 2, 7, 16]) {
      const { head, body, ended } = parse(response, { size, close: false });
      expect(head).toMatchObject({
        status: 200,
        headers: [
          ["transfer-encoding", "chunked"],
          ["x-a", "b"],
        ],
      });
      expect([body, ended]).toEqual(["abcde", true]);
    }
  });

  test("passes each piece of a stream on as it arrives, as server-sent events need", () => {
    const parser = new ResponseParser("GET");
    expect(parser.push(bytes("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n"))).toEqual([
      { type: "head", status: 200, statusText: "OK", headers: [["content-type", "text/event-stream"]] },
    ]);
    const first = parser.push(bytes("data: one\n\n"));
    expect(first.map((e) => e.type === "data" && decoder.decode(e.chunk))).toEqual(["data: one\n\n"]);
    expect(parser.done).toBe(false);
  });

  test("skips interim responses such as 100 Continue and 103 Early Hints", () => {
    const { events } = parse("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 103 Early Hints\r\nLink: </a.css>\r\n\r\nHTTP/1.1 201 Created\r\nContent-Length: 2\r\n\r\nok");
    expect(events.filter((e) => e.type === "head")).toEqual([{ type: "head", status: 201, statusText: "Created", headers: [["content-length", "2"]] }]);
  });

  test("ends at once for HEAD, 204 and 304, whatever the headers say", () => {
    expect(parse("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n", { method: "head", close: false })).toMatchObject({ body: "", ended: true });
    expect(parse("HTTP/1.1 204 No Content\r\n\r\n", { close: false })).toMatchObject({ body: "", ended: true });
    expect(parse("HTTP/1.1 304 Not Modified\r\nContent-Length: 9\r\n\r\n", { close: false })).toMatchObject({ body: "", ended: true });
  });

  test("throws when the connection closes too early", () => {
    expect(() => parse("HTTP/1.1 200 OK\r\nContent-Le")).toThrow("without answering");
    expect(() => parse("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nshort")).toThrow("before the end of the response");
    expect(() => parse("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhel")).toThrow("before the end of the response");
  });

  test("refuses a head over 64 KiB", () => {
    expect(() => new ResponseParser("GET").push(bytes(`HTTP/1.1 200 OK\r\nX-Big: ${"a".repeat(70_000)}`))).toThrow("over 64 KiB");
  });
});
