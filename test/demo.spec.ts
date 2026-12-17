import { expect, test, type Page } from "@playwright/test";

async function boot(page: Page) {
  await page.goto("/_demoer/");
  await expect(page.locator("header")).toContainText("Running", { timeout: 60_000 });
}

async function run(page: Page, command: string) {
  await page.getByRole("tab", { name: "Shell" }).click();
  await page.locator(".xterm").first().click();
  await page.keyboard.type(`${command}\n`);
}

const shell = (page: Page) => page.locator(".xterm-rows").first();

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
