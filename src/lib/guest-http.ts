import { concat } from "./bytes";
import type { Kernel } from "./machine";
import { type Header, header } from "./protocol";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const EMPTY = new Uint8Array(0);
const MAX_HEAD = 64 * 1024;
/** Headers the request writes itself, whatever the caller passes. */
const OWN_HEADERS = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive"]);

export interface GuestRequest {
  method: string;
  path: string;
  headers?: Header[];
  body?: ArrayBuffer;
}

export type ResponseEvent =
  | { type: "head"; status: number; statusText: string; headers: Header[] }
  | { type: "data"; chunk: Uint8Array }
  | { type: "end" };

/** An HTTP/1.1 request to a server in the guest, which closes the connection once it has answered. */
export function encodeRequest(port: number, { method, path, headers = [], body }: GuestRequest) {
  let head = `${method} ${path} HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n`;
  for (const [name, value] of headers) if (!OWN_HEADERS.has(name.toLowerCase())) head += `${name}: ${value}\r\n`;
  if (body?.byteLength) head += `Content-Length: ${body.byteLength}\r\n`;
  return concat(encoder.encode(`${head}\r\n`), body ? new Uint8Array(body) : EMPTY);
}

/** The index of the CRLF CRLF that ends an HTTP head, or -1. */
export function headEnd(buf: Uint8Array) {
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) return i;
  }
  return -1;
}

/** Header names come back lower-cased. */
export function parseHead(bytes: Uint8Array) {
  const [statusLine, ...lines] = decoder.decode(bytes).split("\r\n");
  const match = statusLine.match(/^HTTP\/1\.[01] (\d{3})(?: (.*))?$/);
  if (!match) throw new Error(`malformed status line from the guest: ${JSON.stringify(statusLine.slice(0, 80))}`);
  const headers = lines.flatMap((line): Header[] => {
    const i = line.indexOf(":");
    return i > 0 ? [[line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()]] : [];
  });
  return { status: Number(match[1]), statusText: match[2] ?? "", headers };
}

/** Decodes a chunked body (RFC 9112, section 7.1) as its bytes arrive, in pieces of any size. */
export class ChunkedDecoder {
  #buf: Uint8Array = EMPTY;
  #state: "size" | "data" | "crlf" | "trailer" | "done" = "size";
  #left = 0;

  get done() {
    return this.#state === "done";
  }

  push(bytes: Uint8Array): Uint8Array[] {
    let buf = concat(this.#buf, bytes);
    const chunks: Uint8Array[] = [];
    while (buf.length && this.#state !== "done") {
      if (this.#state === "data") {
        const take = buf.subarray(0, this.#left);
        chunks.push(take);
        this.#left -= take.length;
        buf = buf.subarray(take.length);
        if (!this.#left) this.#state = "crlf";
        continue;
      }
      if (this.#state === "crlf") {
        if (buf[0] === 10) buf = buf.subarray(1);
        else if (buf[0] !== 13) throw new Error("malformed chunked body from the guest: no line break after a chunk");
        else if (buf.length < 2) break;
        else if (buf[1] !== 10) throw new Error("malformed chunked body from the guest: no line break after a chunk");
        else buf = buf.subarray(2);
        this.#state = "size";
        continue;
      }
      const lf = buf.indexOf(10);
      if (lf < 0) {
        if (buf.length > 4096) throw new Error("malformed chunked body from the guest: a chunk size line is too long");
        break;
      }
      const line = decoder.decode(buf.subarray(0, lf)).replace(/\r$/, "");
      buf = buf.subarray(lf + 1);
      if (this.#state === "trailer") {
        if (!line) this.#state = "done";
        continue;
      }
      const size = line.split(";")[0].trim();
      if (!/^[0-9a-f]+$/i.test(size)) throw new Error(`malformed chunked body from the guest: bad chunk size ${JSON.stringify(size.slice(0, 20))}`);
      this.#left = Number.parseInt(size, 16);
      this.#state = this.#left ? "data" : "trailer";
    }
    this.#buf = buf.slice();
    return chunks;
  }
}

/** Reads an HTTP/1.1 response as its bytes arrive: the head once it is complete, then the body in the pieces it came in. */
export class ResponseParser {
  #head: Uint8Array = EMPTY;
  #state: "head" | "body" | "done" = "head";
  /** Bytes of a Content-Length body still to come, or -1 for a body that ends with the connection. */
  #left = -1;
  #chunked?: ChunkedDecoder;
  readonly #method: string;

  constructor(method: string) {
    this.#method = method.toUpperCase();
  }

  get done() {
    return this.#state === "done";
  }

  push(bytes: Uint8Array): ResponseEvent[] {
    const events: ResponseEvent[] = [];
    if (this.#state === "head") {
      let buf = concat(this.#head, bytes);
      for (;;) {
        const end = headEnd(buf);
        if (end < 0) {
          if (buf.length > MAX_HEAD) throw new Error("the guest's response head is over 64 KiB");
          this.#head = buf.slice();
          return events;
        }
        const head = parseHead(buf.subarray(0, end));
        buf = buf.subarray(end + 4);
        // Interim responses such as 100 Continue and 103 Early Hints come before the real one.
        if (head.status >= 100 && head.status < 200 && head.status !== 101) continue;
        events.push({ type: "head", ...head });
        this.#head = EMPTY;
        if (this.#method === "HEAD" || head.status < 200 || head.status === 204 || head.status === 304) {
          this.#state = "done";
          events.push({ type: "end" });
          return events;
        }
        const length = header(head.headers, "content-length");
        if (/chunked/i.test(header(head.headers, "transfer-encoding") ?? "")) this.#chunked = new ChunkedDecoder();
        else if (length !== undefined && /^\d+$/.test(length)) this.#left = Number(length);
        this.#state = "body";
        bytes = buf;
        break;
      }
    }
    if (this.#state === "body") this.#body(bytes, events);
    return events;
  }

  #body(bytes: Uint8Array, events: ResponseEvent[]) {
    if (this.#chunked) {
      for (const chunk of this.#chunked.push(bytes)) if (chunk.length) events.push({ type: "data", chunk });
      if (this.#chunked.done) this.#end(events);
    } else if (this.#left >= 0) {
      const take = bytes.subarray(0, this.#left);
      this.#left -= take.length;
      if (take.length) events.push({ type: "data", chunk: take });
      if (!this.#left) this.#end(events);
    } else if (bytes.length) {
      events.push({ type: "data", chunk: bytes });
    }
  }

  #end(events: ResponseEvent[]) {
    this.#state = "done";
    events.push({ type: "end" });
  }

  /** Ends a body that runs until the connection closes; throws when the connection closed before the response was complete. */
  finish(): ResponseEvent[] {
    if (this.#state === "done") return [];
    if (this.#state === "body" && !this.#chunked && this.#left < 0) {
      this.#state = "done";
      return [{ type: "end" }];
    }
    throw new Error(this.#state === "head" ? "the guest closed the connection without answering" : "the guest closed the connection before the end of the response");
  }
}

/** Sends a request to a server in the guest and yields the response as it arrives; not vm.fetch(), whose browser Response drops Set-Cookie. */
export async function* guestFetch(vm: Kernel, port: number, request: GuestRequest, signal?: AbortSignal): AsyncGenerator<ResponseEvent> {
  const sock = await vm.connect(port);
  const writer = sock.writable.getWriter();
  const reader = sock.readable.getReader();
  // A read can wait forever on a quiet stream, and only cancelling the reader ends it.
  const abort = () => void reader.cancel().catch(() => {});
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await writer.write(encodeRequest(port, request));
    const parser = new ResponseParser(request.method);
    while (!parser.done) {
      const { value, done } = await reader.read();
      if (signal?.aborted) return;
      if (done) return yield* parser.finish();
      yield* parser.push(value);
    }
  } finally {
    signal?.removeEventListener("abort", abort);
    // Only now: closing our side before the response arrives makes Go's HTTP server take it as the client leaving and cancel the request.
    sock.close();
  }
}
