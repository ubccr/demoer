import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

if (!existsSync("public/_demoer/images/disk.img")) throw new Error("No disk image: run pnpm run image first.");

export default defineConfig({
  testDir: "test",
  timeout: 90_000,
  workers: 2,
  use: { baseURL: "http://localhost:4173", viewport: { width: 1280, height: 800 } },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1280, height: 800 } } },
  ],
  webServer: { command: "pnpm run build && pnpm run preview --port 4173 --strictPort", url: "http://localhost:4173/_demoer/", reuseExistingServer: false },
});
