import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/windows",
  outputDir: "test-results/windows",
  workers: 1,
  timeout: 180_000,
  reporter: "list",
  forbidOnly: Boolean(process.env.CI),
});
