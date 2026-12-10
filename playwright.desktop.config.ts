import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/desktop",
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
});
