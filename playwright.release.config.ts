import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/release",
  outputDir: "test-results/release",
  workers: 1,
  timeout: 180_000,
  reporter: "list",
});
