import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/optimization",
  testMatch: "parser.spec.ts",
  outputDir: "test-results/parser",
  workers: 1,
  timeout: 180_000,
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:1423", browserName: "chromium" },
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1 --port 1423 --strictPort",
    url: "http://127.0.0.1:1423",
  },
});
