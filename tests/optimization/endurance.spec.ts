import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import {
  begin,
  cleanup,
  double,
  go,
  library,
  open,
  point,
  seed,
} from "../companion/native";
import { ai, dbQuery } from "../translation/native";
import { processTree } from "./processes";

const output = resolve(
  process.env.ENGLISHREADER_ENDURANCE_OUTPUT ?? "test-results/phase-8",
);

test("Windows mixed reading endurance for at least two hours", async () => {
  const duration = 2 * 60 * 60 * 1000;
  await mkdir(output, { recursive: true });
  const { app, initial, previous, ids } = await begin();
  const { page } = app;
  const samples: unknown[] = [];
  let changes = 0;
  let modeChanges = 0;
  let wordLookups = 0;
  let sentenceLookups = 0;
  let baseline = "";
  let start = 0;
  let visibleCanvasSample = 0;
  const cycles: number[] = [];
  const unhandled: string[] = [];
  page.on("pageerror", (error) => unhandled.push(error.message));
  page.on("crash", () => unhandled.push("WebView2 crashed"));
  let lastSample = -30_000;
  const path = join(output, "endurance.json");
  async function record(done: boolean) {
    const ms = performance.now() - start;
    const canvases = await page.locator(".pdfViewer canvas").count();
    const handles = await processTree(app.pid);
    const ordered = cycles.splice(0).sort((a, b) => a - b);
    samples.push({
      ms,
      changes,
      modeChanges,
      wordLookups,
      sentenceLookups,
      canvases,
      visibleCanvasSample,
      cycleP95Ms: ordered[Math.ceil(ordered.length * 0.95) - 1] ?? null,
      ...handles,
    });
    await writeFile(
      path,
      JSON.stringify(
        { completed: done, requiredMs: duration, samples, unhandled },
        null,
        2,
      ),
    );
    lastSample = ms;
  }
  try {
    await seed(app, initial, ids, [
      library,
      ".tmp/phase5/bilingual-layout.pdf",
    ]);
    baseline = (await ai<{ profile: { baseUrl: string } }>(page, "settings"))
      .profile.baseUrl;
    start = performance.now();
    while (
      performance.now() - start < duration ||
      changes < 100 ||
      modeChanges < 100
    ) {
      const sample = performance.now() - start - lastSample >= 30_000;
      const cycle = performance.now();
      await open(page, ids[changes % ids.length]!);
      changes++;
      const mode = page.getByRole("combobox", { name: "译文显示方式" });
      await mode.selectOption("original");
      await go(page, 1);
      if (sample)
        visibleCanvasSample = await page.locator(".pdfViewer canvas").count();
      const mark = await point(page, "Dr. Reed measured", "measured");
      await page.mouse.click(mark.x, mark.y);
      await expect(
        page.getByRole("dialog", { name: "单词释义" }),
      ).toHaveAttribute("data-query-ms", /[\d.]+/);
      wordLookups++;
      await page.keyboard.press("Escape");
      await double(page, "Dr. Reed measured", "Reed");
      await expect(
        page.getByText(/这是用于验证映射的句子译文/).first(),
      ).toBeVisible();
      sentenceLookups++;
      await mode.selectOption("bilingual");
      await expect(
        page.getByRole("complementary", { name: "中英对照译文" }),
      ).toBeVisible();
      modeChanges++;
      await mode.selectOption("original");
      modeChanges++;
      await page.getByRole("link", { name: "返回书架" }).click();
      await expect(
        page.getByRole("heading", { name: "本地书架", exact: true }),
      ).toBeVisible();
      expect(unhandled).toEqual([]);
      cycles.push(performance.now() - cycle);
      if (sample) await record(false);
    }
    expect(await dbQuery(app.db, "PRAGMA integrity_check")).toEqual([["ok"]]);
    await record(true);
  } finally {
    await cleanup(app, initial, previous, ids, baseline);
  }
});
