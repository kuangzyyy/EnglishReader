import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/optimization",
  testIgnore: "parser.spec.ts",
  outputDir: "test-results/optimization",
  workers: 1,
  timeout: 8_000_000,
  reporter: "list",
});
