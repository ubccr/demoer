import type { Kernel } from "./machine";

export type Header = [name: string, value: string];

export interface GuestResponse {
  status: number;
  statusText: string;
  headers: Header[];
  body: Uint8Array<ArrayBuffer>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// vm.fetch() returns a browser Response, which silently drops Set-Cookie, so requests are written by hand over vm.connect().
export async function guestRequest(
  vm: Kernel,
  port: number,
  { method, path, headers = [], body }: { method: string; path: string; headers?: Header[]; body?: ArrayBuffer },
): Promise<GuestResponse> {
  const sock = await vm.connect(port);
  const writer = sock.writable.getWriter();
  let head = `${method} ${path} HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n`;
  for (const [name, value] of headers) head += `${name}: ${value}\r\n`;
  if (body?.byteLength) head += `Content-Length: ${body.byteLength}\r\n`;
  await writer.write(encoder.encode(`${head}\r\n`));
  if (body?.byteLength) await writer.write(new Uint8Array(body));
  // Closing our side before the response arrives makes Go's HTTP server take it as the client leaving and cancel the request.
  const raw = new Uint8Array(await new Response(sock.readable).arrayBuffer());
  await writer.close().catch(() => {});

  const end = headEnd(raw);
  if (end < 0) throw new Error("malformed response from the guest");
  const { status, statusText, headers: resHeaders } = parseHead(raw.subarray(0, end));
  let resBody = raw.subarray(end + 4);
  if (resHeaders.some(([n, v]) => n === "transfer-encoding" && /chunked/i.test(v))) resBody = dechunk(resBody);
  return { status, statusText, headers: resHeaders, body: resBody.slice() };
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
  const [, status, statusText = ""] = statusLine.match(/^HTTP\/1\.[01] (\d{3}) ?(.*)$/) ?? [];
  const headers = lines.map((line): Header => {
    const i = line.indexOf(":");
    return [line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()];
  });
  return { status: Number(status), statusText, headers };
}

function dechunk(data: Uint8Array) {
  const parts: Uint8Array[] = [];
  let pos = 0;
  for (;;) {
    const lineEnd = data.indexOf(10, pos);
    const size = Number.parseInt(decoder.decode(data.subarray(pos, lineEnd)), 16);
    if (!size) break;
    parts.push(data.subarray(lineEnd + 1, lineEnd + 1 + size));
    pos = lineEnd + 1 + size + 2;
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

// The browser never sees the guest's cookies, so the demo page keeps them and adds them to every request it relays.
export class CookieJar {
  #cookies = new Map<string, string>();

  header() {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  store(setCookie: string) {
    const [pair, ...attrs] = setCookie.split(";");
    const i = pair.indexOf("=");
    const name = pair.slice(0, i).trim();
    const expired = attrs.some((a) => {
      const [k, v = ""] = a.split("=").map((s) => s.trim());
      if (/^max-age$/i.test(k)) return Number(v) <= 0;
      if (/^expires$/i.test(k)) return Date.parse(v) < Date.now();
      return false;
    });
    if (expired) this.#cookies.delete(name);
    else this.#cookies.set(name, pair.slice(i + 1).trim());
  }
}
