import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "@playwright/test";
import { go } from "../companion/native";
import {
  importFiles,
  indexed,
  invoke,
  launch,
  stop,
} from "../translation/native";
import { processTree } from "./processes";

test("measures Windows PDF reading working sets at the same viewport and pages", async () => {
  const output = process.env.ENGLISHREADER_READING_METRICS;
  if (!output || !process.env.ENGLISHREADER_EXPECT_TEST_APP_ID) {
    throw new Error(
      "Configure an isolated application and a reading metric file before running this test",
    );
  }
  test.setTimeout(240_000);
  const fixtures = [
    {
      file: ".tmp/phase8/supplemental/Stage 8 UniGen EMNLP 2024.pdf",
      pages: [1, 2, 4, 7, 11, 14, 1],
    },
    {
      file: ".tmp/pdf-fixtures/large-360.pdf",
      pages: [1, 2, 50, 101, 200, 300, 360, 1],
    },
  ];
  const app = await launch();
  const ids: number[] = [];
  try {
    const page = app.page;
    const viewport = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      scale: devicePixelRatio,
    }));
    const fresh = await processTree(app.pid);
    ids.push(
      ...(await importFiles(
        app,
        fixtures.map(({ file }) => resolve(file)),
      )),
    );
    for (const id of ids) await indexed(page, id);
    const reports = [];
    for (const [index, specimen] of fixtures.entries()) {
      await page.goto(`http://tauri.localhost/#preview/${ids[index]}`);
      const samples = [];
      for (const destination of specimen.pages) {
        const started = performance.now();
        await go(page, destination);
        const navigationMs = performance.now() - started;
        await delay(650);
        samples.push({
          page: destination,
          navigationMs,
          canvases: await page.locator(".pdfViewer canvas").count(),
          ...(await processTree(app.pid)),
        });
      }
      await page.getByRole("link", { name: "返回书架" }).click();
      await expect(
        page.getByRole("heading", { name: "本地书架", exact: true }),
      ).toBeVisible();
      await expect(page.locator(".pdfViewer canvas")).toHaveCount(0);
      await delay(1_000);
      reports.push({
        sample: basename(specimen.file),
        samples,
        closed: await processTree(app.pid),
      });
    }
    await mkdir(dirname(output), { recursive: true });
    await writeFile(
      output,
      JSON.stringify({ viewport, fresh, documents: reports }, null, 2),
    );
  } finally {
    for (const id of ids)
      await invoke(app.page, "delete_document", { id }).catch(() => {});
    await stop(app);
  }
});
