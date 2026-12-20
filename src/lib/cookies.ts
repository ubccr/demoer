import type { Header } from "./protocol";

export interface CookieChange {
  name: string;
  value: string;
  path: string;
  /** Milliseconds since the epoch; a session cookie has none. */
  expires?: number;
  /** The cookie expired already, which is how a server deletes one. */
  remove: boolean;
}

/** The default Path of a cookie set in answer to requestPath (RFC 6265, section 5.1.4): the path up to its last "/". */
export function defaultPath(requestPath: string) {
  const path = requestPath.split(/[?#]/)[0];
  const slash = path.lastIndexOf("/");
  return path.startsWith("/") && slash > 0 ? path.slice(0, slash) : "/";
}

/** A Set-Cookie header as a change to the browser's cookies, leaving out Domain, Secure, HttpOnly and SameSite, which do not apply to cookies the relay sends itself. */
export function parseSetCookie(setCookie: string, requestPath: string, now = Date.now()): CookieChange | undefined {
  const [pair, ...attributes] = setCookie.split(";");
  const eq = pair.indexOf("=");
  const name = pair.slice(0, eq).trim();
  if (eq < 0 || !name) return undefined;
  let value = pair.slice(eq + 1).trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
  const change: CookieChange = { name, value, path: defaultPath(requestPath), remove: false };
  let maxAge: number | undefined;
  for (const attribute of attributes) {
    const i = attribute.indexOf("=");
    const key = (i < 0 ? attribute : attribute.slice(0, i)).trim().toLowerCase();
    const v = i < 0 ? "" : attribute.slice(i + 1).trim();
    if (key === "path" && v.startsWith("/")) change.path = v;
    else if (key === "expires" && !Number.isNaN(Date.parse(v))) change.expires = Date.parse(v);
    else if (key === "max-age" && /^-?\d+$/.test(v)) maxAge = Number(v);
  }
  // Max-Age wins over Expires (RFC 6265, section 5.3).
  if (maxAge !== undefined) change.expires = now + maxAge * 1000;
  change.remove = change.expires !== undefined && change.expires <= now;
  return change;
}

/** Whether a cookie's Path covers requestPath (RFC 6265, section 5.1.4). */
export function pathMatches(cookiePath: string, requestPath: string) {
  const path = requestPath.split(/[?#]/)[0] || "/";
  if (path === cookiePath) return true;
  return path.startsWith(cookiePath) && (cookiePath.endsWith("/") || path[cookiePath.length] === "/");
}

/** The browser's cookies as the demo page sees them: document.cookie, unless a test gives its own. */
export interface DocumentCookies {
  get(): string;
  set(cookie: string): void;
}

const documentCookies: DocumentCookies = { get: () => document.cookie, set: (cookie) => void (document.cookie = cookie) };

const serialize = ({ name, value, path, expires, remove }: CookieChange) =>
  `${name}=${value}; Path=${path}${remove ? "; Max-Age=0" : expires === undefined ? "" : `; Expires=${new Date(expires).toUTCString()}`}`;

const pairs = (cookies: string) => cookies.split("; ").filter(Boolean);
const nameOf = (pair: string) => pair.slice(0, Math.max(pair.indexOf("="), 0));

/** The app's cookies, kept in the browser so the app's scripts see them in document.cookie and the ones they set reach the app. */
export class AppCookies {
  /** Cookies the demo page cannot read back: those for a narrower path than "/", which document.cookie on /_demoer/ leaves out, and any the browser refused, such as a __Host- cookie over plain HTTP. */
  #held = new Map<string, CookieChange>();

  constructor(
    private readonly jar: DocumentCookies = documentCookies,
    private readonly now = () => Date.now(),
  ) {}

  /** The Cookie header for a request to path, longest cookie paths first (RFC 6265, section 5.4). */
  header(path: string) {
    const held = [...this.#held.values()]
      .filter((c) => (c.expires === undefined || c.expires > this.now()) && pathMatches(c.path, path))
      .sort((a, b) => b.path.length - a.path.length);
    const heldAtRoot = new Set(held.filter((c) => c.path === "/").map((c) => c.name));
    const visible = pairs(this.jar.get()).filter((pair) => !heldAtRoot.has(nameOf(pair)));
    return [...held.map((c) => `${c.name}=${c.value}`), ...visible].join("; ");
  }

  /** Stores the cookies set by a response to a request for requestPath. */
  apply(headers: Header[], requestPath: string) {
    for (const [name, value] of headers) {
      if (name.toLowerCase() !== "set-cookie") continue;
      const change = parseSetCookie(value, requestPath, this.now());
      if (!change) continue;
      const key = `${change.path}\n${change.name}`;
      this.jar.set(serialize(change));
      const readable = change.path === "/" && pairs(this.jar.get()).includes(`${change.name}=${change.value}`);
      if (change.remove || readable) this.#held.delete(key);
      else this.#held.set(key, change);
    }
  }
}
