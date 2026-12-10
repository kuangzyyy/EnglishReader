import { expect, test } from "@playwright/test";

test("switches between the four pages and preserves navigation history", async ({
  page,
}) => {
  await page.goto("/");
  const navigation = page.getByRole("navigation", { name: "主导航" });
  await expect(
    page.getByRole("heading", { name: "本地书架", level: 1 }),
  ).toBeVisible();

  for (const name of ["PDF 阅读器", "生词本", "软件设置", "本地书架"]) {
    const link = navigation.getByRole("link", { name });
    await link.click();
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
    await expect(link).toHaveAttribute("aria-current", "page");
  }

  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "软件设置", level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText(
    "请在桌面应用中查看本地存储状态。",
  );
});

test("a direct link displays storage status returned by desktop IPC", async ({
  page,
}) => {
  const path = "C:/Users/test/AppData/Local/io.github.englishreader.desktop";
  await page.addInitScript((dataDirectory) => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        invoke(command: string) {
          if (command !== "storage_status")
            throw new Error(`Unexpected command: ${command}`);
          return Promise.resolve({ dataDirectory, schemaVersion: 1 });
        },
      },
    });
  }, path);

  await page.goto("/#settings");
  const storage = page.getByRole("region", { name: "本地存储" });
  await expect(storage.getByText("已就绪", { exact: true })).toBeVisible();
  await expect(storage.getByText(path, { exact: true })).toBeVisible();
});
