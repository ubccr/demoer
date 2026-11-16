import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
    // Each test file gets its own in-memory database: db/index.ts opens DATABASE_URL when it is first imported.
    env: {
      DATABASE_URL: ":memory:",
      BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
      BETTER_AUTH_URL: "http://localhost:3000",
      FRONTEND_URL: "http://localhost:3000",
      FRONTEND_DIST: "/nonexistent",
      TRUSTED_PROXY_HOPS: "0",
      ALLOW_COMPOSE_EDITING: "true",
      MAX_TUTORIALS_PER_AUTHOR: "3",
      LOG_LEVEL: "silent",
    },
  },
})
