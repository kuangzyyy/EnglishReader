import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/vocabulary",
  outputDir: "test-results/vocabulary",
  workers: 1,
  timeout: 480_000,
  reporter: "list",
});
