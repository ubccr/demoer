import { expect, test } from "@playwright/test";

test("the index page lists the demos and opens one on its subdomain", async ({ page }, info) => {
  test.skip(info.project.name === "serve", "demoer serve has no index page");
  await page.goto("http://localhost:4173/");
  const nginx = page.getByRole("link", { name: /^Nginx/ });
  await expect(nginx).toHaveJSProperty("href", "http://nginx.localhost:4173/");
  await expect(nginx).toContainText("Serve a page with nginx");
  await expect(page.getByRole("link", { name: /^Slurm/ })).toHaveJSProperty("href", "http://slurm.localhost:4173/");
  await expect(page.getByText("This browser can't run the demos")).toBeHidden();
  await nginx.click();
  await expect(page).toHaveURL("http://nginx.localhost:4173/_demoer/");
  await expect(page.locator("header")).toContainText("Running", { timeout: 60_000 });
  await page.getByRole("link", { name: "Demoer: all demos" }).click();
  await expect(page).toHaveURL("http://localhost:4173/");
});

test("the header has no link without an index page", async ({ page }, info) => {
  test.skip(info.project.name !== "serve", "the other projects have an index page");
  await page.goto("/_demoer/");
  await expect(page.locator("header")).toContainText("Demoer");
  await expect(page.locator("header").getByRole("link")).toHaveCount(0);
});
