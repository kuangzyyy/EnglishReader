import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/translation",
  outputDir: "test-results/translation",
  timeout: 600_000,
  workers: 1,
  reporter: "list",
});
