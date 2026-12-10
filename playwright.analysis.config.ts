import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/analysis",
  outputDir: "test-results/analysis",
  timeout: 240_000,
  workers: 1,
  reporter: "list",
  forbidOnly: Boolean(process.env.CI),
});
