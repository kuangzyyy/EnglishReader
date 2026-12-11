import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/dictionary",
  outputDir: "test-results/dictionary",
  timeout: 240_000,
  workers: 1,
  reporter: "list",
});
