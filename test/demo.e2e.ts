import { lookup } from "node:dns/promises";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { PIECE } from "../src/lib/pack-format";

async function boot(page: Page) {
  await page.goto("/_demoer/");
  await expect(page.locator("header")).toContainText("Running", { timeout: 60_000 });
}

const shellPanel = (page: Page) => page.getByRole("tabpanel", { name: "Shell" });
const shell = (page: Page) => shellPanel(page).locator(".xterm-rows");

async function run(page: Page, command: string) {
  await page.getByRole("tab", { name: "Shell" }).click();
  await shellPanel(page).locator(".xterm").click();
  await page.keyboard.type(`${command}\n`);
}

/** Opens the Site tab and returns the app's frame, once nginx's page is in it. */
async function openSite(page: Page) {
  await page.getByRole("tab", { name: "Site" }).click();
  await expect(page.frameLocator("iframe").locator("h1")).toHaveText("Welcome to nginx", { timeout: 20_000 });
  return page.frames().find((frame) => frame.parentFrame() === page.mainFrame())!;
}

/** Drags in small steps, since the dock only starts a drag once the pointer has moved a few pixels. */
async function drag(page: Page, from: Locator, to: Locator) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}

interface Upstream {
  /** The bytes sent to the browser since it was last emptied, by file name. */
  sent: Map<string, number>;
  /** Answers a request with 404 instead of passing it on, when it returns true. */
  missing?: (req: http.IncomingMessage) => boolean;
  /** Breaks the connection halfway through the reply to a request, when it returns true. */
  cut?: (req: http.IncomingMessage) => boolean;
  rewrite?: (html: string) => string;
}

const test = base.extend<{ visit: (upstream: Upstream) => Promise<Page> }>({
  /** Opens the demo in a browser with an HTTP cache, which WebKit lacks in the contexts tests get by default, through a proxy that counts what is sent and can interfere. */
  visit: async ({ playwright, browserName, baseURL, viewport }, use) => {
    const target = new URL(baseURL!);
    // The server listens on localhost's first address, which is ::1 on GitHub's runners, but Bun's http.request tries only 127.0.0.1 for the name.
    const { address } = await lookup("localhost");
    const closing: (() => unknown)[] = [];
    await use(async (upstream) => {
      const proxy = http.createServer((req, res) => {
        if (upstream.missing?.(req)) return void res.writeHead(404).end();
        const name = req.url!.split("?")[0].split("/").pop() || "index.html";
        const file = name.endsWith(".pack") ? "pack" : name;
        const count = (chunk: Buffer) => upstream.sent.set(file, (upstream.sent.get(file) ?? 0) + chunk.length);
        const forward = http.request({ host: address, port: target.port, path: req.url, method: req.method, headers: { ...req.headers, host: target.host } }, async (response) => {
          if (file === "index.html" && upstream.rewrite) {
            const html = upstream.rewrite(Buffer.concat(await response.toArray()).toString());
            res.writeHead(200, { "content-type": "text/html" }).end(html);
            return;
          }
          res.writeHead(response.statusCode!, response.headers);
          if (upstream.cut?.(req)) {
            const body = Buffer.concat(await response.toArray());
            res.write(body.subarray(0, body.length / 2), () => res.destroy());
            return;
          }
          response.on("data", count);
          response.pipe(res);
        });
        forward.on("error", () => res.destroy());
        req.pipe(forward);
      });
      closing.push(() => {
        proxy.closeAllConnections();
        proxy.close();
      });
      await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
      const profile = await mkdtemp(path.join(tmpdir(), "demoer-e2e-"));
      closing.push(() => rm(profile, { recursive: true, force: true }));
      const context = await playwright[browserName].launchPersistentContext(profile, { viewport });
      closing.push(() => context.close());
      const page = await context.newPage();
      await page.goto(`http://${target.hostname}:${(proxy.address() as AddressInfo).port}/_demoer/`);
      return page;
    });
    for (const close of closing.reverse()) await close();
  },
});

test("runs commands in the shell", async ({ page }) => {
  await boot(page);
  await run(page, "echo $((6 * 7))");
  await expect(shell(page)).toContainText("42");
});

test("shows the app in the Site tab and in a new tab", async ({ page, context }) => {
  await boot(page);
  await openSite(page);
  await expect(page.getByRole("tab", { name: "Access log" })).toBeVisible();

  const [popup] = await Promise.all([context.waitForEvent("page"), page.getByRole("button", { name: "Open in new tab" }).click()]);
  await expect(popup.locator("h1")).toHaveText("Welcome to nginx");
  expect(new URL(popup.url()).pathname).toBe("/");
});

test("pages follow the hash", async ({ page }) => {
  await boot(page);
  const guide = page.locator(".prose");
  await expect(guide.locator("h1")).toHaveText("Nginx web server");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page).toHaveURL(/#2$/);
  await expect(guide.locator("h1")).not.toHaveText("Nginx web server");
  await page.getByRole("button", { name: "Previous" }).click();
  await expect(page).toHaveURL(/#1$/);
  await expect(guide.locator("h1")).toHaveText("Nginx web server");

  await page.getByRole("button", { name: "Contents" }).click();
  const items = page.getByRole("menuitem");
  await expect(items.first()).toBeVisible();
  const last = (await items.count()) - 1;
  const title = (await items.nth(last).innerText()).replace(/^\d+\s*/, "");
  await items.nth(last).click();
  await expect(page).toHaveURL(new RegExp(`#${last + 1}$`));
  await expect(guide.locator("h1")).toHaveText(title);
});

test("explains that the demo runs in the browser", async ({ page }) => {
  await page.goto("/_demoer/");
  await page.getByRole("button", { name: "About Demoer" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("runs in your browser");
  await expect(dialog).toContainText("Shell, Access log, and Site");
  await expect(dialog.getByRole("link", { name: "unkernel" })).toHaveAttribute("href", "https://github.com/pithings/unkernel");
  const licenses = await dialog.getByRole("link", { name: "Licenses" }).getAttribute("href");
  expect(await (await page.request.get(licenses!)).text()).toContain("GNU GENERAL PUBLIC LICENSE");
});

test("moves a tab to another panel without restarting it, and keeps the layout", async ({ page }) => {
  await boot(page);
  await run(page, "echo marker-$((6 * 7))");
  await expect(shell(page)).toContainText("marker-42");

  const bottom = page.locator("[data-tabset-id=bottom]");
  await drag(page, page.getByRole("tab", { name: "Shell" }), bottom.locator("[data-tab-panels]"));
  await expect(bottom.getByRole("tab", { name: "Shell" })).toHaveAttribute("aria-selected", "true");
  await expect(shell(page)).toContainText("marker-42");

  await page.reload();
  await boot(page);
  await expect(bottom.getByRole("tab", { name: "Shell" })).toBeVisible();

  await page.getByRole("button", { name: "Layout" }).click();
  await page.getByRole("menuitem", { name: "Reset layout" }).click();
  await expect(bottom.getByRole("tab", { name: "Shell" })).toHaveCount(0);
  await expect(page.locator("[data-tabset-id=right]").getByRole("tab", { name: "Shell" })).toBeVisible();
});

test.describe("in a narrow window", () => {
  test.use({ viewport: { width: 390, height: 760 } });

  test("shows the guide above one panel with the other tabs", async ({ page }) => {
    await boot(page);
    const bottom = page.locator("[data-tabset-id=bottom]");
    const bar = page.getByRole("separator");
    await expect(bar).toHaveCount(1);
    await expect(bottom.getByRole("tab")).toHaveText(["Shell", "Site", "Access log"]);
    await expect(page.getByRole("button", { name: "Layout" })).toHaveCount(0);

    const top = async () => (await bar.boundingBox())!.y;
    const before = await top();
    await drag(page, bar, page.locator("header"));
    const raised = await top();
    expect(raised).toBeLessThan(before - 50);
    await page.reload();
    await boot(page);
    expect(await top()).toBeCloseTo(raised, 0);

    await bottom.getByRole("tab", { name: "Site" }).click();
    await page.getByTitle("Hide panel").click();
    await expect(page.locator("[data-tabset-collapsed]").first()).toBeVisible();
    await page.getByRole("button", { name: "Run in the Shell tab" }).first().click();
    await expect(shell(page)).toContainText("<!doctype html>");
    await expect(shell(page)).toBeVisible();
  });

  test("keeps the shell and both layouts when the window gets wider and narrow again", async ({ page }) => {
    await boot(page);
    await run(page, "echo marker-$((6 * 7))");
    await expect(shell(page)).toContainText("marker-42");

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator("[data-tabset-id=right]").getByRole("tab", { name: "Shell" })).toBeVisible();
    await expect(shell(page)).toContainText("marker-42");
    await drag(page, page.getByRole("tab", { name: "Shell" }), page.locator("[data-tabset-id=bottom] [data-tab-panels]"));

    await page.setViewportSize({ width: 390, height: 760 });
    await expect(page.getByRole("separator")).toHaveCount(1);
    await expect(shell(page)).toContainText("marker-42");

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator("[data-tabset-id=bottom]").getByRole("tab")).toHaveText(["Access log", "Shell"]);
  });
});

test("keeps changes across reloads until Reset", async ({ page }) => {
  const check = "test -e /var/www/html/index.html; echo exists=$?";
  await boot(page);
  await run(page, `rm /var/www/html/index.html; sync; ${check}`);
  await expect(shell(page)).toContainText("exists=1");

  await page.reload();
  await boot(page);
  await run(page, check);
  await expect(shell(page)).toContainText("exists=1");

  await page.getByRole("button", { name: "Reset" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Reset" }).click();
  await page.waitForEvent("load");
  await boot(page);
  await run(page, check);
  await expect(shell(page)).toContainText("exists=0");
});

/** The bytes sent since the last call, once the machine runs and its downloads have stopped. */
async function downloaded(page: Page, { sent }: Upstream) {
  await expect(page.locator("header")).toContainText("Running", { timeout: 60_000 });
  const total = () => [...sent.values()].reduce((sum, n) => sum + n, 0);
  for (let before = -1; before !== total(); ) {
    before = total();
    await page.waitForTimeout(2000);
  }
  const bytes = { total: total(), disk: sent.get("disk.img") ?? 0, pack: sent.get("pack") ?? 0 };
  sent.clear();
  return bytes;
}

test.describe("the packed disk", () => {
  test.skip(({ baseURL }) => baseURL!.endsWith(":4174"), "demoer serve has no pack");

  test("is what a visit downloads, once", async ({ visit }, info) => {
    const upstream: Upstream = { sent: new Map() };
    const page = await visit(upstream);
    const first = await downloaded(page, upstream);
    expect(first.pack).toBeGreaterThan(PIECE);
    expect(first.disk).toBeLessThanOrEqual(PIECE);

    await page.reload();
    const reloaded = await downloaded(page, upstream);
    await page.getByRole("button", { name: "Reset" }).click();
    await Promise.all([page.waitForEvent("load"), page.getByRole("alertdialog").getByRole("button", { name: "Reset" }).click()]);
    const reset = await downloaded(page, upstream);
    info.annotations.push({ type: "bytes", description: JSON.stringify({ first, reloaded, reset }) });
    expect(reloaded.total).toBeLessThan(first.total / 4);
    expect(reset.total).toBeLessThan(first.total / 4);

    if (info.project.name !== "chromium") return;
    const devtools = await page.context().newCDPSession(page);
    await Promise.all([page.waitForEvent("load"), devtools.send("Page.reload", { ignoreCache: true })]);
    const forced = await downloaded(page, upstream);
    expect(forced.disk).toBeLessThanOrEqual(PIECE);
  });

  test("is used by a demo without an app, whose worker leaves every other page to the web server", async ({ visit }) => {
    const upstream: Upstream = { sent: new Map(), rewrite: (html) => html.replace(/,"app":\{[^}]*\}/, "") };
    const page = await visit(upstream);
    const first = await downloaded(page, upstream);
    await expect(page.getByRole("tab", { name: "Site" })).toHaveCount(0);
    expect(first.pack).toBeGreaterThan(PIECE);
    expect(first.disk).toBeLessThanOrEqual(PIECE);

    const other = await page.context().newPage();
    // The web server's page at / sends the visitor on to the demo, so only its first reply is waited for.
    await other.goto(new URL("/", page.url()).href, { waitUntil: "commit", timeout: 15_000 });
    await expect(other).toHaveURL(/\/_demoer\/$/);
  });

  test("is not needed: disk.img serves without it", async ({ visit }) => {
    const upstream: Upstream = { sent: new Map(), missing: (req) => req.url!.includes(".pack") };
    const page = await visit(upstream);
    expect((await downloaded(page, upstream)).disk).toBeGreaterThan(PIECE);
    await openSite(page);
  });

  test("may stop downloading partway", async ({ visit }) => {
    let cuts = 0;
    const upstream: Upstream = {
      sent: new Map(),
      cut(req) {
        // The index, which starts at 0, arrives whole.
        if (!req.url!.includes(".pack") || req.headers.range?.startsWith("bytes=0-")) return false;
        cuts++;
        return true;
      },
    };
    const page = await visit(upstream);
    expect((await downloaded(page, upstream)).disk).toBeGreaterThan(PIECE);
    expect(cuts).toBeGreaterThan(0);
    await openSite(page);
  });
});

test("runs a guide's code block in the shell, highlighted", async ({ page }) => {
  await boot(page);
  await expect(page.locator(".prose pre code.hljs").first()).toBeVisible();
  await expect(page.locator(".prose pre code [class^=hljs-]").first()).toBeAttached();

  await page.locator(".prose").getByRole("button", { name: "Run" }).first().click();
  await expect(page.getByRole("tab", { name: "Shell" })).toHaveAttribute("aria-selected", "true");
  await expect(shell(page)).toContainText("<title>Welcome to nginx</title>");
});

test("the terminal and code blocks follow the system's color scheme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await boot(page);
  const panel = shellPanel(page).locator(".term-panel");
  const code = page.locator(".prose pre").first();
  await expect(panel).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(shell(page)).toHaveCSS("color", "rgb(39, 39, 42)");
  await expect(code).toHaveCSS("background-color", "rgb(255, 255, 255)");

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(panel).toHaveCSS("background-color", "rgb(9, 9, 11)");
  await expect(shell(page)).toHaveCSS("color", "rgb(228, 228, 231)");
  await expect(code).toHaveCSS("background-color", "rgb(9, 9, 11)");
});

test("offers a new shell when the shell exits", async ({ page }) => {
  await boot(page);
  await run(page, "exit");
  await expect(shell(page)).toContainText("The shell exited. Press Enter to start a new shell.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("echo again-$((40 + 2))\n");
  await expect(shell(page)).toContainText("again-42");
});

// An nginx server for localhost, the Host the relay sends, that echoes what it was sent, sets a cookie, redirects to its own address and streams.
const ECHO_SERVER = `sudo tee /etc/nginx/conf.d/e2e.conf >/dev/null <<'EOF'
server {
listen 80;
server_name localhost;
root /var/www/html;
location = /e2e/headers { default_type text/plain; echo "csrf=$http_x_csrf_token origin=$http_origin referer=$http_referer host=$http_host cookie=$http_cookie"; }
location = /e2e/set { default_type text/plain; add_header Set-Cookie "flavor=oatmeal; Path=/"; echo set; }
location = /e2e/redirect { return 302 http://localhost/e2e/landed; }
location = /e2e/landed { default_type text/plain; echo landed; }
location = /e2e/stream { default_type text/plain; echo first; echo_flush; echo_sleep 2; echo second; }
}
EOF
sudo nginx -s reload && sleep 1 && echo reloaded-$((6 * 7))`;

test("relays the app's headers, cookies, redirects and streamed bodies", async ({ page }) => {
  await boot(page);
  await run(page, ECHO_SERVER);
  await expect(shell(page)).toContainText("reloaded-42", { timeout: 20_000 });
  const site = await openSite(page);
  const origin = new URL(page.url()).origin;

  await site.evaluate(() => fetch("/e2e/set").then((r) => r.text()));
  expect(await site.evaluate(() => document.cookie)).toContain("flavor=oatmeal");
  await site.evaluate(() => {
    document.cookie = "fromjs=1; path=/";
  });
  const echoed = await site.evaluate(() => fetch("/e2e/headers", { method: "POST", headers: { "X-CSRF-Token": "t0k" } }).then((r) => r.text()));
  expect(echoed).toContain("csrf=t0k origin=http://localhost:80 referer=http://localhost:80/ host=localhost:80");
  expect(echoed).toMatch(/cookie=.*flavor=oatmeal/);
  expect(echoed).toMatch(/cookie=.*fromjs=1/);

  const landed = await site.evaluate(() => fetch("/e2e/redirect").then(async (r) => ({ url: r.url, text: await r.text() })));
  expect(landed).toEqual({ url: `${origin}/e2e/landed`, text: "landed\n" });

  const streamed = await site.evaluate(async () => {
    const started = performance.now();
    const reader = (await fetch("/e2e/stream")).body!.getReader();
    const decoder = new TextDecoder();
    const first = decoder.decode((await reader.read()).value);
    const firstAt = performance.now() - started;
    let rest = "";
    for (let part = await reader.read(); !part.done; part = await reader.read()) rest += decoder.decode(part.value);
    return { first, rest, gap: performance.now() - started - firstAt };
  });
  expect(streamed.first).toBe("first\n");
  expect(streamed.rest).toBe("second\n");
  expect(streamed.gap).toBeGreaterThan(1500);

  // A form's POST navigates, and Chromium then shows the service worker its Origin, unlike a fetch's.
  const [submitted] = await Promise.all([
    page.waitForResponse((r) => r.url() === `${origin}/e2e/headers` && r.request().isNavigationRequest()),
    site.evaluate(() => {
      const form = Object.assign(document.createElement("form"), { method: "post", action: "/e2e/headers" });
      document.body.append(form);
      form.submit();
    }),
  ]);
  expect(await submitted.text()).toContain("origin=http://localhost:80 referer=http://localhost:80/ ");
});

test("carries the app's WebSockets to the machine", async ({ page }) => {
  await boot(page);
  const site = await openSite(page);

  // nginx answers with its page instead of switching protocols, so the socket closes with the status the machine gave.
  const refused = await site.evaluate(
    () =>
      new Promise((resolve) => {
        const socket = new WebSocket("/");
        const events: string[] = [];
        socket.onerror = () => events.push("error");
        socket.onclose = ({ code, reason }) => resolve({ events, code, reason, url: socket.url });
      }),
  );
  expect(refused).toEqual({ events: ["error"], code: 1006, reason: "200 OK", url: `${new URL(page.url()).origin.replace(/^http/, "ws")}/` });
});
