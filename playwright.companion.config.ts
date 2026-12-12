import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/companion",
  outputDir: "test-results/companion",
  workers: 1,
  timeout: 480_000,
  reporter: "list",
});
