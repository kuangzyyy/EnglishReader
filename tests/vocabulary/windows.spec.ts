import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { point, profile } from "../companion/native";
import {
  ai,
  dbQuery,
  importFiles,
  indexed,
  invoke,
  launch,
  restore,
  stop,
} from "../translation/native";
import type { Profile } from "../../src/features/translation/api";
import type { Lookup } from "../../src/features/dictionary/service";
import {
  button,
  capture,
  closePreview,
  nativePrintWindow,
  output,
  preview,
  python,
  pythonEnv,
  request,
  save,
  vocabularyPage,
  word,
} from "./native";

const unknown = "zoxerquv";
const ownKeys = ["run", "child", "go", "study", "leaf", "leave", unknown];

async function lookup(page: Page, query: string) {
  const area = page.getByRole("dialog", { name: "查词典" });
  if (!(await area.isVisible())) await button(page, "查词典").click();
  await area.getByLabel("词典搜索").fill(query);
  await area.getByRole("button", { name: "查询", exact: true }).click();
  return area;
}

async function clickReaderWord(page: Page, id: number) {
  await page.goto("http://tauri.localhost/#preview/" + id);
  const location = await point(
    page,
    "The children went running through the leaves.",
    "running",
  );
  await page.mouse.click(location.x, location.y);
  return page.getByRole("dialog", { name: "单词释义" });
}

for (const offline of [false, true]) {
  test(
    offline
      ? "complete vocabulary workflow without API credentials or a reachable provider"
      : "complete vocabulary workflow adds zero API requests with credentials configured",
    async () => {
      await mkdir(output, { recursive: true });
      await python(
        "python",
        [resolve("tests/vocabulary/fixtures.py"), "pdfs", output],
        { env: pythonEnv },
      );
      const metrics: Record<string, unknown> = {};
      let apiRequests = 0;
      const server = createServer((_request, response) => {
        apiRequests++;
        response.writeHead(500).end();
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing loopback address");
      const mock = `http://127.0.0.1:${address.port}/v1`;
      if (offline)
        await new Promise<void>((done) => server.close(() => done()));
      let app = await launch();
      let page = app.page;
      const { profile: initial } = await ai<{ profile: Profile }>(
        page,
        "settings",
      );
      const previous = await dbQuery<[[string]]>(
        app.db,
        "SELECT value FROM app_metadata WHERE key='ai_profile'",
      );
      const known = await request<string[]>(page, "status", { keys: ownKeys });
      expect(known).toEqual([]);
      const ids: number[] = [];
      try {
        const testProfile = profile(
          initial,
          mock,
          "vocabulary-network-counter",
        );
        await ai(page, "save", {
          profile: testProfile,
          key: offline ? null : randomUUID(),
          delete: offline,
        });
        expect((await ai<{ hasKey: boolean }>(page, "settings")).hasKey).toBe(
          !offline,
        );
        ids.push(
          ...(await importFiles(
            app,
            [1, 2].map((index) =>
              join(output, `Vocabulary Stage 7 Reader ${index}.pdf`),
            ),
          )),
        );
        await Promise.all(ids.map((id) => indexed(page, id)));
        const first = await clickReaderWord(page, ids[0]!);
        const saveRun = first.getByRole("button", {
          name: "收藏 run",
          exact: true,
        });
        await expect(saveRun).toHaveAttribute("aria-pressed", "false");
        await expect(
          first.getByRole("heading", { name: "run", exact: true }),
        ).toBeVisible();
        await expect(
          first.getByRole("heading", { name: "running", exact: true }),
        ).toHaveCount(0);
        const added = performance.now();
        await saveRun.click();
        await expect(
          first.getByRole("button", { name: "取消收藏 run", exact: true }),
        ).toHaveAttribute("aria-pressed", "true");
        metrics.favoriteMs = performance.now() - added;
        await expect(first).toBeVisible();
        await page.screenshot({ path: join(output, "pdf-word-favorite.png") });
        const second = await clickReaderWord(page, ids[1]!);
        const removeRun = second.getByRole("button", {
          name: "取消收藏 run",
          exact: true,
        });
        await expect(removeRun).toHaveAttribute("aria-pressed", "true");
        const removed = performance.now();
        await removeRun.click();
        await expect(
          second.getByRole("button", { name: "收藏 run", exact: true }),
        ).toHaveAttribute("aria-pressed", "false");
        metrics.unfavoriteMs = performance.now() - removed;
        await page.keyboard.press("Escape");

        for (const [term, lemma] of [
          ["running", "run"],
          ["studies", "study"],
          ["children", "child"],
          ["went", "go"],
        ] as const) {
          const entry = await invoke<Lookup>(page, "lookup_word", {
            text: term,
          });
          expect(entry.favoriteChoices.map((choice) => choice.key)).toEqual([
            lemma,
          ]);
          const dialog = await lookup(page, term);
          await dialog
            .getByRole("button", { name: `收藏 ${lemma}`, exact: true })
            .click();
          await expect(
            dialog.getByRole("button", {
              name: `取消收藏 ${lemma}`,
              exact: true,
            }),
          ).toBeVisible();
        }
        const ambiguous = await lookup(page, "leaves");
        await ambiguous
          .getByRole("button", { name: "选择收藏词条", exact: true })
          .click();
        for (const lemma of ["leaf", "leave"])
          await expect(
            ambiguous.getByRole("heading", { name: lemma, exact: true }),
          ).toBeVisible();
        await expect(
          ambiguous.getByRole("heading", { name: "leaves", exact: true }),
        ).toHaveCount(0);
        await expect(
          ambiguous.getByRole("button", { name: "收藏 leaf", exact: true }),
        ).toBeVisible();
        await expect(
          ambiguous.getByRole("button", { name: "收藏 leave", exact: true }),
        ).toBeVisible();
        await ambiguous
          .getByRole("button", { name: "收藏 leaf", exact: true })
          .click();
        await ambiguous
          .getByRole("button", { name: "选择收藏词条", exact: true })
          .click();
        await ambiguous
          .getByRole("button", { name: "收藏 leave", exact: true })
          .click();
        await page.keyboard.press("Escape");

        await invoke(page, "delete_document", { id: ids[0] });
        await page.goto("http://tauri.localhost/#library");
        const opened = performance.now();
        await vocabularyPage(page);
        await expect(word(page, "run")).toBeVisible();
        await expect(word(page, "run")).toContainText("v.");
        await expect(
          word(page, "run").getByText("词形", { exact: true }),
        ).toHaveCount(0);
        metrics.firstOpenMs = performance.now() - opened;
        expect(
          await dbQuery(
            app.db,
            "SELECT name FROM pragma_table_info('word_favorites')",
          ),
        ).toEqual([["id"], ["query_key"], ["display"], ["saved_at"]]);
        const localRun = await invoke<Lookup>(page, "lookup_word", {
          text: "run",
        });
        const senses = localRun.entries
          .find((entry) => entry.headword === "run")!
          .senses.filter((sense) => sense.language === "zh");
        expect(senses.length).toBeGreaterThan(8);
        await expect(
          word(page, "run").locator(".vocabulary-meanings > li"),
        ).toHaveCount(senses.length);

        await button(page, "手动添加").click();
        await page
          .getByRole("textbox", { name: "添加英文单词" })
          .fill("running");
        await button(page, "添加").click();
        await expect(
          page.getByText("已收藏 run。", { exact: true }),
        ).toBeVisible();
        expect(
          await dbQuery(
            app.db,
            "SELECT count(*) FROM word_favorites WHERE query_key='run'",
          ),
        ).toEqual([[1]]);
        await page.getByRole("textbox", { name: "添加英文单词" }).fill(unknown);
        await button(page, "添加").click();
        await expect(word(page, unknown)).toContainText("暂无中文词典释义");
        await button(page, "手动添加").click();

        let search = page.getByRole("searchbox", { name: "搜索生词" });
        await search.fill("RUN");
        await expect(word(page, "run")).toBeVisible();
        await expect(word(page, "study")).toHaveCount(0);
        await search.fill(senses[0]!.gloss.slice(0, 4));
        await expect(word(page, "run")).toBeVisible();
        await expect(word(page, unknown)).toHaveCount(0);
        await search.fill("");
        const order = page.getByLabel("生词排序");
        for (const [value, firstName] of [
          ["word_asc", "child"],
          ["word_desc", unknown],
          ["oldest", "run"],
          ["newest", unknown],
        ]) {
          await order.selectOption(value!);
          await expect(
            page
              .getByRole("list", { name: "生词列表" })
              .getByRole("listitem", { name: /.+/ })
              .first(),
          ).toHaveAccessibleName(firstName!);
        }
        await page.screenshot({ path: join(output, "vocabulary.png") });
        for (const [voice, label] of [
          ["gb", "英式"],
          ["us", "美式"],
        ] as const) {
          const audio = capture("vocabulary-" + voice);
          await audio.ready;
          await button(page, `${label}发音 run`).click();
          const result = await audio.complete;
          expect(result.peak).toBeGreaterThan(0.02);
          metrics["audio_" + voice] = result;
        }
        expect((metrics.audio_gb as { sha256: string }).sha256).not.toBe(
          (metrics.audio_us as { sha256: string }).sha256,
        );
        await button(page, "英式发音 run").click();
        await expect(
          page.locator('[data-voice="gb"][data-audio-ms]'),
        ).toBeVisible();
        await button(page, "美式发音 study").click();
        await expect(
          word(page, "study").locator('[data-voice="us"][data-audio-ms]'),
        ).toBeVisible();
        await expect(
          page.locator('[data-voice="gb"][data-audio-ms]'),
        ).toHaveCount(0);

        await stop(app);
        app = await launch();
        page = app.page;
        search = page.getByRole("searchbox", { name: "搜索生词" });
        await vocabularyPage(page);
        await expect(word(page, unknown)).toBeVisible();
        await ai(page, "save", {
          profile: testProfile,
          key: null,
          delete: true,
        });
        expect((await ai<{ hasKey: boolean }>(page, "settings")).hasKey).toBe(
          false,
        );
        expect(apiRequests).toBe(0);
        await page
          .getByRole("checkbox", { name: "选择 run", exact: true })
          .check();
        await page
          .getByRole("checkbox", { name: "选择 study", exact: true })
          .check();
        await button(page, "导出").click();
        await page.getByLabel("导出范围").selectOption("selection");
        await page.getByLabel("包含收藏时间").check();
        const csv = await save(app, page, "保存文件", "选中生词 & 释义.csv");
        await search.fill("ch");
        await expect(word(page, "child")).toBeVisible();
        await page.getByLabel("导出范围").selectOption("search");
        await page.getByLabel("导出格式").selectOption("xlsx");
        const xlsx = await save(app, page, "保存文件", "搜索结果.xlsx");
        await search.fill("");
        await page.getByLabel("导出范围").selectOption("all");
        await page.getByLabel("导出格式").selectOption("print");
        const paper = await preview(app);
        await paper.screenshot({ path: join(output, "a4-print-preview.png") });
        const pdf = await save(app, paper, "另存为 PDF", "生词表 A4.pdf");
        const openingPrint = button(paper, "Windows 打印").click();
        metrics.nativePrintWindow = await nativePrintWindow(app, true);
        await openingPrint;
        await expect(paper.getByRole("alert")).toHaveCount(0);
        await closePreview(app, paper);
        const artifacts = [];
        for (const file of [csv, xlsx, pdf]) {
          artifacts.push(
            JSON.parse(
              (
                await python(
                  "python",
                  [
                    resolve("tests/vocabulary/validate_export.py"),
                    file,
                    ...(file === pdf ? [csv] : []),
                  ],
                  { env: pythonEnv },
                )
              ).stdout,
            ),
          );
        }
        expect(artifacts[0]).toMatchObject({
          words: 2,
          date: true,
          names: ["study", "run"],
          positions: expect.arrayContaining(["n.", "v."]),
        });
        expect(artifacts[1].rows).toBeGreaterThanOrEqual(1);
        metrics.exports = artifacts;

        await word(page, unknown)
          .getByRole("button", { name: `取消收藏 ${unknown}` })
          .click();
        await expect(word(page, unknown)).toHaveCount(0);
        await search.fill("lea");
        await expect(word(page, "leave")).toBeVisible();
        await button(page, "全选搜索结果").click();
        await expect(
          page.getByText("已选 2 个", { exact: true }),
        ).toBeVisible();
        await button(page, "批量删除").click();
        await button(page, "取消").click();
        await expect(word(page, "leave")).toBeVisible();
        await button(page, "批量删除").click();
        await button(page, "确认删除").click();
        await expect(word(page, "leave")).toHaveCount(0);
        expect(apiRequests).toBe(0);
        metrics.apiRequests = apiRequests;
        metrics.providerReachable = !offline;
      } finally {
        server.close();
        await writeFile(
          join(output, offline ? "functional-offline.json" : "functional.json"),
          JSON.stringify(metrics, null, 2),
        );
        const added = await dbQuery<[number][]>(
          app.db,
          "SELECT id FROM word_favorites WHERE query_key IN (SELECT value FROM json_each(?))",
          [JSON.stringify(ownKeys)],
        );
        await request(page, "delete", { ids: added.flat() }).catch(() => {});
        for (const id of ids)
          await invoke(page, "delete_document", { id }).catch(() => {});
        await restore(app, initial, previous[0]?.[0], mock).catch(() => {});
        await stop(app).catch(() => {});
      }
    },
  );
}
