import { access, mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { launch, stop } from "../translation/native";
import {
  button,
  chooseSave,
  closePreview,
  output,
  preview,
  python,
  pythonEnv,
  request,
  vocabularyPage,
} from "./native";

test("cancels a 10,000-word PDF export and removes the staged parts", async () => {
  await mkdir(output, { recursive: true });
  const app = await launch();
  let ids: number[] = [];
  try {
    const seed = await python(
      "python",
      [resolve("tests/vocabulary/fixtures.py"), "seed", app.db, "10000"],
      { env: pythonEnv, maxBuffer: 2_000_000 },
    );
    ({ ids } = JSON.parse(seed.stdout) as { ids: number[] });
    expect(ids).toHaveLength(10_000);
    await vocabularyPage(app.page);
    await button(app.page, "导出").click();
    await app.page.getByLabel("导出格式").selectOption("print");
    const paper = await preview(app);
    const target = await chooseSave(
      app,
      paper,
      "另存为 PDF",
      "cancelled-10000.pdf",
    );
    await expect(
      paper.getByRole("status").filter({ hasText: "正在生成第" }),
    ).toBeVisible();
    const started = performance.now();
    await button(paper, "取消导出").click();
    await expect(
      paper.getByText("已取消导出。", { exact: true }),
    ).toBeVisible();
    await expect(button(paper, "另存为 PDF")).toBeEnabled();
    const elapsedMs = performance.now() - started;
    await expect(access(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      (await readdir(output)).filter((file) =>
        file.startsWith(".englishreader-print-"),
      ),
    ).toEqual([]);
    await closePreview(app, paper);
    await writeFile(
      join(output, "cancellation.json"),
      JSON.stringify(
        {
          words: ids.length,
          elapsedMs,
          filePublished: false,
          stagedDirectories: 0,
        },
        null,
        2,
      ),
    );
  } finally {
    if (ids.length) await request(app.page, "delete", { ids }).catch(() => {});
    await stop(app);
  }
});
