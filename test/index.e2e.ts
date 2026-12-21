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
});
