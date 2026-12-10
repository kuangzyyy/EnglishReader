import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/desktop",
  outputDir: "test-results/smoke",
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
});
