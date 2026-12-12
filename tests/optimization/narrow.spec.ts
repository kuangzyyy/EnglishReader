import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import {
  begin,
  button,
  cleanup,
  input,
  library,
  open,
  ps,
  seed,
} from "../companion/native";
import { ai } from "../translation/native";

const output = resolve("test-results/phase-8/narrow");

test("Windows narrow reading window retains navigation and key controls", async () => {
  test.setTimeout(120_000);
  await mkdir(output, { recursive: true });
  const { app, initial, previous, ids } = await begin();
  const { page } = app;
  let baseUrl = "";
  try {
    await seed(app, initial, ids, [library]);
    baseUrl = (await ai<{ profile: { baseUrl: string } }>(page, "settings"))
      .profile.baseUrl;
    const dpiScale = await page.evaluate(() => window.devicePixelRatio);
    const width = Math.round(696 * dpiScale);
    const height = Math.round(553 * dpiScale);
    await ps(`
      Add-Type -Namespace ReaderTest -Name WindowSize -MemberDefinition @'
      [DllImport("user32.dll", SetLastError=true)]
      public static extern bool SetWindowPos(IntPtr handle, IntPtr after, int x, int y, int width, int height, uint flags);
'@
      $handle = (Get-Process -Id ${app.pid}).MainWindowHandle
      if (![ReaderTest.WindowSize]::SetWindowPos($handle, [IntPtr]::Zero, 0, 0, ${width}, ${height}, 0x16)) { throw 'Could not resize the test window' }
    `);
    await expect
      .poll(() => page.evaluate(() => window.innerWidth))
      .toBeLessThan(725);
    const metrics = await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      dpr: window.devicePixelRatio,
    }));
    expect(metrics.width).toBeGreaterThanOrEqual(670);

    async function capture(filename: string) {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(metrics.width);
      await page.screenshot({ path: join(output, `${filename}.png`) });
    }

    await page.getByRole("link", { name: "本地书架", exact: true }).click();
    await expect(button(page, "导入 PDF")).toBeInViewport();
    await capture("library");
    await page.getByRole("link", { name: "生词本", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "生词本" }),
    ).toBeInViewport();
    await capture("vocabulary");
    await page.getByRole("link", { name: "软件设置", exact: true }).click();
    await expect(page.getByLabel("API Base URL")).toBeVisible();
    await capture("settings");

    await open(page, ids[0]!);
    await expect(page.locator(".pdfViewer canvas").first()).toBeVisible();
    await capture("reader");
    const mode = page.getByRole("combobox", { name: "译文显示方式" });
    await mode.selectOption("bilingual");
    await expect(
      page.getByRole("complementary", { name: "中英对照译文" }),
    ).toBeInViewport();
    await capture("bilingual");
    await mode.selectOption("original");
    await button(page, "查词典").click();
    await page.getByLabel("词典搜索").fill("water");
    await button(page, "查询").click();
    await expect(page.getByRole("dialog", { name: "查词典" })).toHaveAttribute(
      "data-query-ms",
      /[\d.]+/,
    );
    await capture("dictionary");
    await page.keyboard.press("Escape");
    await button(page, "AI 伴读").click();
    await expect(input(page)).toBeInViewport();
    await capture("companion");
    await writeFile(
      join(output, "viewport.json"),
      JSON.stringify(metrics, null, 2),
    );
  } finally {
    await cleanup(app, initial, previous, ids, baseUrl);
  }
});
