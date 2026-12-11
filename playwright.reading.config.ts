import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/reading",
  workers: 1,
  timeout: 480_000,
  retries: 0,
  reporter: "list",
  outputDir: "test-results/reading",
});
