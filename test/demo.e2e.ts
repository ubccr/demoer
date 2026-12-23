import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";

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

test("Reset boots from the browser's cache", async ({ playwright, baseURL, viewport }, info) => {
  test.skip(info.project.name !== "webkit", "only WebKit bypasses its cache on a page with a service worker");
  let sent = 0;
  const target = new URL(baseURL!);
  const proxy = http.createServer((req, res) => {
    const upstream = http.request({ host: "127.0.0.1", port: target.port, path: req.url, method: req.method, headers: { ...req.headers, host: target.host } }, (response) => {
      res.writeHead(response.statusCode!, response.headers);
      response.on("data", (chunk: Buffer) => (sent += chunk.length));
      response.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  // WebKit keeps no HTTP cache in the temporary contexts tests get by default.
  const profile = await mkdtemp(path.join(tmpdir(), "demoer-e2e-"));
  const context = await playwright.webkit.launchPersistentContext(profile, { viewport });

  /** The bytes sent since the last call, once the machine runs and its downloads have stopped. */
  const downloaded = async (page: Page) => {
    await expect(page.locator("header")).toContainText("Running", { timeout: 60_000 });
    for (let before = -1; before !== sent; ) {
      before = sent;
      await page.waitForTimeout(2000);
    }
    const bytes = sent;
    sent = 0;
    return bytes;
  };

  try {
    const page = await context.newPage();
    await page.goto(`http://${target.hostname}:${(proxy.address() as AddressInfo).port}/_demoer/`);
    const first = await downloaded(page);
    await page.getByRole("button", { name: "Reset" }).click();
    await Promise.all([page.waitForEvent("load"), page.getByRole("alertdialog").getByRole("button", { name: "Reset" }).click()]);
    const again = await downloaded(page);
    info.annotations.push({ type: "bytes", description: `${first} first, ${again} after Reset` });
    expect(again).toBeLessThan(first / 4);
  } finally {
    await context.close();
    proxy.closeAllConnections();
    proxy.close();
    await rm(profile, { recursive: true, force: true });
  }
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
