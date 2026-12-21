import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

if (!existsSync(".demoer/images/nginx/disk.img")) throw new Error("No disk image for the nginx demo the tests use: run bun run image nginx first.");

const desktop = (device: string, baseURL: string) => ({ ...devices[device], viewport: { width: 1280, height: 800 }, baseURL });

export default defineConfig({
  testDir: "test",
  // Not *.spec.ts or *.test.ts, which bun test would pick up too.
  testMatch: "*.e2e.ts",
  timeout: 90_000,
  workers: 2,
  projects: [
    // preview --all serves each demo on its own subdomain.
    { name: "chromium", use: desktop("Desktop Chrome", "http://nginx.localhost:4173") },
    { name: "webkit", use: desktop("Desktop Safari", "http://nginx.localhost:4173") },
    { name: "serve", use: desktop("Desktop Chrome", "http://localhost:4174") },
  ],
  webServer: [
    // Only nginx has a disk image in CI, so the other demos are built without the check, and without a machine.
    { command: "bun cli/main.ts check nginx && bun cli/main.ts build --all --no-check && bun cli/main.ts preview --all --port 4173", url: "http://localhost:4173/", reuseExistingServer: false },
    { command: "bun cli/main.ts serve nginx --port 4174", url: "http://localhost:4174/_demoer/", reuseExistingServer: false },
  ],
});
