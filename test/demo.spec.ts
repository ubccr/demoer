import { expect, type Locator, test, type Page } from "@playwright/test";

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
  await page.getByRole("tab", { name: "Site" }).click();
  await expect(page.frameLocator("iframe").locator("h1")).toHaveText("Welcome to nginx", { timeout: 20_000 });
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
  const last = (await items.count()) - 1;
  const title = (await items.nth(last).innerText()).replace(/^\d+\s*/, "");
  await items.nth(last).click();
  await expect(page).toHaveURL(new RegExp(`#${last + 1}$`));
  await expect(guide.locator("h1")).toHaveText(title);
});

test("explains that the demo runs in the browser", async ({ page }) => {
  await page.goto("/_demoer/");
  await page.getByRole("button", { name: "About this demo" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("runs in your browser");
  await expect(dialog.getByRole("link", { name: "unkernel" })).toHaveAttribute("href", "https://github.com/pithings/unkernel");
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
