import type { Header } from "./protocol";

/** Connection-level headers (RFC 9110, section 7.6.1), which never pass through a proxy. */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]);

/** The browser's request headers the app gets: not the connection-level ones, Host or Content-Length (the relay writes those), Cookie (the demo page adds the app's cookies) or Accept-Encoding (the browser does not decode a compressed body from a service worker). */
export function forwardedRequestHeaders(headers: Iterable<[string, string]>): Header[] {
  const skip = new Set([...HOP_BY_HOP, "host", "content-length", "cookie", "accept-encoding"]);
  return [...headers].filter(([name]) => !skip.has(name.toLowerCase()) && !name.toLowerCase().startsWith("proxy-"));
}

/** Origin and Referer as the browser sends them on a same-origin request, which a service worker does not see among the request's headers. Chromium does show it a submitted form's Origin, and a second one would fail the app's CSRF check. */
export function sameOriginHeaders({ headers: seen, method, referrer, referrerPolicy }: Pick<Request, "headers" | "method" | "referrer" | "referrerPolicy">, origin: string): Header[] {
  const headers: Header[] = [];
  if (method !== "GET" && method !== "HEAD" && !seen.has("origin")) headers.push(["origin", origin]);
  if (referrerPolicy !== "no-referrer" && referrer.startsWith(`${origin}/`)) {
    headers.push(["referer", referrerPolicy === "origin" || referrerPolicy === "strict-origin" ? `${origin}/` : referrer.split("#")[0]]);
  }
  return headers;
}

/** The response headers the browser gets: the demo page stored the cookies from Set-Cookie, and the body's length and encoding are the relay's to choose. */
export function browserResponseHeaders(headers: Header[]): Header[] {
  const skip = new Set([...HOP_BY_HOP, "set-cookie", "content-length", "content-encoding"]);
  return headers.filter(([name]) => !skip.has(name.toLowerCase()));
}

/** The app thinks it runs at http://localhost:<port>, the Host it is sent, so Origin and Referer from the demo's own origin are rewritten to match, or CSRF checks that compare them to Host fail. */
export function toGuestRequestHeaders(headers: Header[], { port, pageOrigin }: { port: number; pageOrigin: string }): Header[] {
  const guestOrigin = `http://localhost:${port}`;
  return headers.map(([name, value]): Header => {
    const lower = name.toLowerCase();
    if (lower === "origin" && value === pageOrigin) return [name, guestOrigin];
    if (lower === "referer" && (value === pageOrigin || value.startsWith(`${pageOrigin}/`))) return [name, guestOrigin + value.slice(pageOrigin.length)];
    return [name, value];
  });
}

/** A redirect to the app's own address (http://localhost or http://localhost:<port>) becomes a path, so the browser stays on the demo's origin instead of going to the visitor's localhost. */
export function fromGuestResponseHeaders(headers: Header[], { port }: { port: number }): Header[] {
  const own = new RegExp(`^https?://(localhost|127\\.0\\.0\\.1)(:${port})?(?=[/?#]|$)`, "i");
  return headers.map(([name, value]): Header => (name.toLowerCase() === "location" ? [name, value.replace(own, "") || "/"] : [name, value]));
}
