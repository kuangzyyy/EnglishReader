import { mkdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { sampleWorkingSet } from "../translation/measurement";
import { dbQuery, launch, stop } from "../translation/native";
import {
  button,
  closePreview,
  output,
  preview,
  python,
  pythonEnv,
  request,
  save,
  vocabularyPage,
} from "./native";

test("measures real dictionary entries in a released WebView2 window", async () => {
  test.setTimeout(720_000);
  await mkdir(output, { recursive: true });
  const data: Record<string, Record<string, unknown>> = {};
  for (const amount of [1_000, 10_000]) {
    const metrics: Record<string, unknown> = {};
    data[amount] = metrics;
    let app = await launch();
    let page = app.page;
    let ids: number[] = [];
    const sample = await sampleWorkingSet(app.pid);
    try {
      const [{ 0: existing }] = await dbQuery<[[number]]>(
        app.db,
        "SELECT count(*) FROM word_favorites",
      );
      const prepared = JSON.parse(
        (
          await python(
            "python",
            [
              resolve("tests/vocabulary/fixtures.py"),
              "seed",
              app.db,
              String(amount),
            ],
            { maxBuffer: 2_000_000, env: pythonEnv },
          )
        ).stdout,
      ) as {
        ids: number[];
        bytes: number;
        pages: number;
      };
      ids = prepared.ids;
      expect(ids).toHaveLength(amount);
      metrics.vocabularyBytes = prepared.bytes;
      metrics.vocabularyPages = prepared.pages;
      metrics.wholeDatabaseBytes = (await stat(app.db)).size;
      const initial = performance.now();
      await vocabularyPage(page);
      const list = page.getByRole("list", { name: "生词列表" });
      await expect(list.locator(".vocabulary-row")).toHaveCount(24);
      await expect(page.getByTestId("vocabulary-count")).toHaveText(
        `共 ${(amount + existing).toLocaleString("zh-CN")} 个生词`,
      );
      metrics.loadMs = performance.now() - initial;
      const first = await list
        .locator(".vocabulary-row")
        .first()
        .getAttribute("data-word-id");
      const sorted = performance.now();
      await page.getByLabel("生词排序").selectOption("word_asc");
      await expect(list.locator(".vocabulary-row").first()).not.toHaveAttribute(
        "data-word-id",
        first!,
      );
      metrics.sortMs = performance.now() - sorted;
      const search = page.getByRole("searchbox", { name: "搜索生词" });
      const searched = performance.now();
      await search.fill("地");
      const matches = page.getByTestId("vocabulary-matches");
      await expect(matches).not.toHaveText(`匹配 ${amount + existing} 个`);
      await expect(matches).toHaveText(/匹配 \d+ 个/);
      await expect(list.locator(".vocabulary-row").first()).toContainText("地");
      metrics.searchMs = performance.now() - searched;
      metrics.searchMatches = await matches.textContent();
      await search.fill("");
      await expect(matches).toHaveCount(0);
      await button(page, "下一页").click();
      await expect(
        page.getByRole("navigation", { name: "生词分页" }),
      ).toContainText("第 2 /");
      await expect(list.locator(".vocabulary-row")).toHaveCount(24);
      await button(page, "全选").click();
      await expect(
        page.getByText(`已选 ${amount + existing} 个`, { exact: true }),
      ).toBeVisible();
      await button(page, "清除选择").click();
      if (amount === 10_000) {
        await page.screenshot({ path: join(output, "vocabulary-10000.png") });
      }
      await button(page, "导出").click();
      let csvReference = "";
      for (const format of ["csv", "xlsx"] as const) {
        await page.getByLabel("导出格式").selectOption(format);
        const began = performance.now();
        const path = await save(
          app,
          page,
          "保存文件",
          `benchmark-${amount}.${format}`,
        );
        metrics[format + "Ms"] = performance.now() - began;
        metrics[format + "Bytes"] = (await stat(path)).size;
        if (format === "csv") csvReference = path;
        const verified = JSON.parse(
          (
            await python(
              "python",
              [resolve("tests/vocabulary/validate_export.py"), path],
              { env: pythonEnv },
            )
          ).stdout,
        );
        expect(verified.words ?? verified.rows).toBeGreaterThanOrEqual(
          amount + existing,
        );
      }
      await page.getByLabel("导出格式").selectOption("print");
      const layout = performance.now();
      const paper = await preview(app);
      metrics.previewMs = performance.now() - layout;
      const printing = performance.now();
      const pdf = await save(
        app,
        paper,
        "另存为 PDF",
        `benchmark-${amount}.pdf`,
      );
      metrics.pdfMs = performance.now() - printing;
      metrics.pdfBytes = (await stat(pdf)).size;
      await closePreview(app, paper);
      metrics.memory = await sample();
      metrics.pdf = JSON.parse(
        (
          await python(
            "python",
            [resolve("tests/vocabulary/validate_export.py"), pdf, csvReference],
            { env: pythonEnv, timeout: 180_000 },
          )
        ).stdout,
      );
      if (amount === 10_000) {
        await stop(app);
        app = await launch();
        page = app.page;
        await vocabularyPage(page);
        await expect(page.getByTestId("vocabulary-count")).toHaveText(
          `共 ${(amount + existing).toLocaleString("zh-CN")} 个生词`,
        );
      }
    } finally {
      metrics.memory ??= await sample().catch(() => undefined);
      await writeFile(
        join(output, "benchmark.json"),
        JSON.stringify(data, null, 2),
      );
      if (ids.length) await request(page, "delete", { ids });
      await stop(app).catch(() => {});
    }
  }
});
