import { describe, expect, test } from "bun:test";
import { AppCookies, type DocumentCookies, defaultPath, parseSetCookie, pathMatches } from "./cookies";
import { afterTag, injectAfterHead } from "./inject";
import { browserResponseHeaders, forwardedRequestHeaders, fromGuestResponseHeaders, sameOriginHeaders, toGuestRequestHeaders } from "./proxy-headers";

const NOW = Date.parse("2026-12-20T00:00:00Z");

describe("request and response headers", () => {
  test("forward everything but connection-level headers, Host, Cookie, Content-Length and Accept-Encoding", () => {
    const headers = new Headers({
      accept: "*/*",
      "x-csrf-token": "t0k",
      "x-requested-with": "XMLHttpRequest",
      range: "bytes=0-99",
      cookie: "a=1",
      "accept-encoding": "gzip",
      connection: "keep-alive",
      "content-length": "5",
      "proxy-authorization": "x",
    });
    expect(
      forwardedRequestHeaders(headers)
        .map(([n]) => n)
        .sort(),
    ).toEqual(["accept", "range", "x-csrf-token", "x-requested-with"]);
  });

  test("put back Origin and Referer, which a service worker does not see", () => {
    const origin = "https://demo.example.org";
    const of = (method: string, referrer: string, referrerPolicy: ReferrerPolicy = "strict-origin-when-cross-origin", headers = new Headers()) =>
      sameOriginHeaders({ headers, method, referrer, referrerPolicy }, origin);
    expect(of("GET", `${origin}/admin/?q=1#top`)).toEqual([["referer", `${origin}/admin/?q=1`]]);
    expect(of("POST", `${origin}/form`)).toEqual([
      ["origin", origin],
      ["referer", `${origin}/form`],
    ]);
    expect(of("POST", `${origin}/form`, "no-referrer")).toEqual([["origin", origin]]);
    expect(of("GET", `${origin}/deep/page`, "strict-origin")).toEqual([["referer", `${origin}/`]]);
    expect(of("POST", "", undefined, new Headers({ origin }))).toEqual([]);
    expect(of("GET", "")).toEqual([]);
    expect(of("GET", "about:client")).toEqual([]);
    expect(of("GET", "https://elsewhere.example/")).toEqual([]);
  });

  test("rewrite Origin and Referer from the demo's origin to the app's own", () => {
    const out = toGuestRequestHeaders(
      [
        ["origin", "https://demo.example.org"],
        ["referer", "https://demo.example.org/admin/?a=1"],
        ["x-other", "https://demo.example.org"],
      ],
      { port: 8000, pageOrigin: "https://demo.example.org" },
    );
    expect(out).toEqual([
      ["origin", "http://localhost:8000"],
      ["referer", "http://localhost:8000/admin/?a=1"],
      ["x-other", "https://demo.example.org"],
    ]);
    expect(toGuestRequestHeaders([["referer", "https://demo.example.org.evil/x"]], { port: 80, pageOrigin: "https://demo.example.org" })).toEqual([["referer", "https://demo.example.org.evil/x"]]);
  });

  test("turn redirects to the app's own address into paths", () => {
    const location = (value: string, port = 80) => fromGuestResponseHeaders([["location", value]], { port })[0][1];
    expect(location("http://localhost/login?next=/")).toBe("/login?next=/");
    expect(location("http://localhost:80/a")).toBe("/a");
    expect(location("http://127.0.0.1:8000/a", 8000)).toBe("/a");
    expect(location("http://localhost:8000")).toBe("http://localhost:8000");
    expect(location("http://localhost", 80)).toBe("/");
    expect(location("https://example.org/a")).toBe("https://example.org/a");
    expect(location("http://localhostage.com/a")).toBe("http://localhostage.com/a");
  });

  test("keep the cookies, length and encoding of a response from the browser", () => {
    expect(
      browserResponseHeaders([
        ["content-type", "text/html"],
        ["set-cookie", "a=1"],
        ["content-length", "9"],
        ["content-encoding", "gzip"],
        ["transfer-encoding", "chunked"],
        ["x-a", "b"],
      ]),
    ).toEqual([
      ["content-type", "text/html"],
      ["x-a", "b"],
    ]);
  });
});

/** document.cookie as the demo page at /_demoer/ sees it: it takes cookies for any path but shows only those whose path covers its own. */
class PageCookies implements DocumentCookies {
  cookies = new Map<string, { name: string; value: string; path: string }>();
  constructor(private readonly refuses = (_name: string) => false) {}
  get() {
    return [...this.cookies.values()]
      .filter((c) => pathMatches(c.path, "/_demoer/"))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  }
  set(cookie: string) {
    const change = parseSetCookie(cookie, "/_demoer/", NOW);
    if (!change || this.refuses(change.name)) return;
    if (change.remove) this.cookies.delete(`${change.path} ${change.name}`);
    else this.cookies.set(`${change.path} ${change.name}`, change);
  }
}

describe("cookies", () => {
  test("default to the request's directory as their Path", () => {
    expect(["/", "/login", "/admin/login", "/admin/", "/a?b=/c/d", ""].map(defaultPath)).toEqual(["/", "/", "/admin", "/admin", "/", "/"]);
  });

  test("parse the attributes of Set-Cookie", () => {
    expect(parseSetCookie('session="abc=123"; Path=/app; HttpOnly; Secure; SameSite=Strict; Domain=localhost', "/login", NOW)).toEqual({
      name: "session",
      value: "abc=123",
      path: "/app",
      remove: false,
    });
    expect(parseSetCookie("a=1; Max-Age=60; Expires=Wed, 01 Jan 2020 00:00:00 GMT", "/", NOW)).toMatchObject({ expires: NOW + 60_000, remove: false });
    expect(parseSetCookie("a=; Expires=Thu, 01 Jan 1970 00:00:00 GMT", "/", NOW)).toMatchObject({ remove: true });
    expect(parseSetCookie("a=1; Max-Age=0", "/", NOW)).toMatchObject({ remove: true });
    expect(parseSetCookie("novalue", "/", NOW)).toBeUndefined();
    expect(parseSetCookie("=x", "/", NOW)).toBeUndefined();
  });

  test("match paths on whole segments", () => {
    expect(pathMatches("/", "/anything")).toBe(true);
    expect(pathMatches("/admin", "/admin")).toBe(true);
    expect(pathMatches("/admin", "/admin/users")).toBe(true);
    expect(pathMatches("/admin", "/administrator")).toBe(false);
    expect(pathMatches("/admin/", "/admin/x")).toBe(true);
  });

  test("go into document.cookie, where the app's scripts read and change them", () => {
    const page = new PageCookies();
    const cookies = new AppCookies(page, () => NOW);
    cookies.apply(
      [
        ["set-cookie", "session=abc; Path=/; HttpOnly"],
        ["content-type", "text/plain"],
      ],
      "/login",
    );
    expect(page.get()).toBe("session=abc");
    page.set("theme=dark; Path=/");
    expect(cookies.header("/")).toBe("session=abc; theme=dark");
    page.set("session=; Max-Age=0; Path=/");
    expect(cookies.header("/")).toBe("theme=dark");
  });

  test("keep the ones document.cookie cannot show the page: narrower paths and refused cookies", () => {
    let now = NOW;
    const page = new PageCookies((name) => name.startsWith("__Host-"));
    const cookies = new AppCookies(page, () => now);
    cookies.apply(
      [
        ["set-cookie", "csrf=1"],
        ["set-cookie", "__Host-id=2; Path=/; Secure"],
        ["set-cookie", "short=3; Max-Age=10"],
      ],
      "/admin/login",
    );
    expect([...page.cookies.values()].map((c) => `${c.name} ${c.path}`)).toEqual(["csrf /admin", "short /admin"]);
    expect(cookies.header("/admin/users")).toBe("csrf=1; short=3; __Host-id=2");
    expect(cookies.header("/")).toBe("__Host-id=2");
    now += 11_000;
    expect(cookies.header("/admin")).toBe("csrf=1; __Host-id=2");
    cookies.apply([["set-cookie", "csrf=gone; Path=/admin; Max-Age=0"]], "/admin");
    expect(cookies.header("/admin")).toBe("__Host-id=2");
    expect(page.cookies.size).toBe(1);
  });
});

describe("injectAfterHead", () => {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  async function inject(html: string, size = Infinity) {
    const parts: Uint8Array[] = [];
    const input = encoder.encode(html);
    for (let i = 0; i < input.length; i += size) parts.push(input.subarray(i, i + size));
    const out = new Response(new Blob(parts as BlobPart[]).stream().pipeThrough(injectAfterHead("<script>S</script>")));
    return decoder.decode(await out.arrayBuffer());
  }

  test("puts the snippet right after <head>, in any case and with attributes", async () => {
    expect(await inject("<!doctype html><html><HEAD lang=en><title>t</title></HEAD>")).toBe("<!doctype html><html><HEAD lang=en><script>S</script><title>t</title></HEAD>");
  });

  test("does the same however the document is split", async () => {
    for (const size of [1, 2, 5]) expect(await inject("<html><head><title>x</title></head><body>hi</body>", size)).toBe("<html><head><script>S</script><title>x</title></head><body>hi</body>");
  });

  test("is not fooled by <header>", async () => {
    expect(await inject("<!DOCTYPE html><body><header>x</header>")).toBe("<!DOCTYPE html><script>S</script><body><header>x</header>");
  });

  test("goes after the doctype, or first, when there is no <head>", async () => {
    expect(await inject("<p>bare</p>")).toBe("<script>S</script><p>bare</p>");
    expect(await inject("<!doctype html>\n<p>x</p>")).toBe("<!doctype html><script>S</script>\n<p>x</p>");
  });

  test("afterTag waits for the end of a tag that is cut off", () => {
    expect(afterTag(encoder.encode("<head"), "<head")).toBe(-1);
    expect(afterTag(encoder.encode("<head class"), "<head")).toBe(-1);
    expect(afterTag(encoder.encode("<head>"), "<head")).toBe(6);
  });
});
