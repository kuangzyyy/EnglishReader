import { stat } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect, test } from "@playwright/test";

test("the Windows WebView navigates and reads actual SQLite storage over IPC", async () => {
  const browser = await chromium.connectOverCDP("http://127.0.0.1:9222", {
    timeout: 10_000,
  });

  try {
    const contexts = browser.contexts();
    let page = contexts
      .flatMap((context) => context.pages())
      .find((entry) =>
        /^(http:\/\/127\.0\.0\.1:1420|https?:\/\/tauri\.localhost)(\/|$)/.test(
          entry.url(),
        ),
      );
    if (!page) {
      const context = contexts[0];
      if (!context) throw new Error("WebView2 browser context is unavailable");
      page = await context.waitForEvent("page", { timeout: 10_000 });
    }

    await expect(page).toHaveTitle("EnglishReader");
    const navigation = page.getByRole("navigation", { name: "主导航" });
    for (const name of ["本地书架", "PDF 阅读器", "生词本", "软件设置"]) {
      const link = navigation.getByRole("link", { name });
      await link.click();
      await expect(link).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    }

    const storage = page.getByRole("region", { name: "本地存储" });
    await expect(storage.getByText("已就绪", { exact: true })).toBeVisible();
    const details = storage.getByRole("definition");
    await expect(details).toHaveText([
      "已就绪",
      "10",
      new RegExp(
        (
          process.env.ENGLISHREADER_EXPECT_TEST_APP_ID ??
          "io.github.englishreader.desktop"
        ).replaceAll(".", "\\.") + "$",
        "i",
      ),
    ]);
    const dataDirectory = await details.nth(2).innerText();
    for (const folder of [
      "documents",
      "database",
      "cache",
      "dictionaries",
      "audio",
      "logs",
    ]) {
      expect((await stat(join(dataDirectory, folder))).isDirectory()).toBe(
        true,
      );
    }
    const database = await stat(
      join(dataDirectory, "database", "englishreader.sqlite3"),
    );
    expect(database.size).toBeGreaterThan(0);
  } finally {
    await browser.close();
  }
});
