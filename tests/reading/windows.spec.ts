import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type {
  BilingualPage,
  SentenceTranslation,
} from "../../src/features/reader/reading-translation";
import type { Profile } from "../../src/features/translation/api";
import { sampleWorkingSet } from "../translation/measurement";
import { startMock } from "../translation/mock";
import {
  ai,
  dbQuery,
  enqueue,
  importFiles,
  index,
  indexed,
  invoke,
  launch,
  ps,
  restore,
  state,
  stop,
} from "../translation/native";

const output = resolve("test-results/phase-5");
const samples = [
  ".tmp/phase5/bilingual-layout.pdf",
  ".tmp/pdf-stage2/analysis-layout.pdf",
  ".tmp/pdf-stage2/references/acl-2024.pdf",
  ".tmp/stage3/dense-multi-news.pdf",
  ".tmp/pdf-fixtures/large-360.pdf",
];
const source = (page: Page) => page.getByLabel("阅读区域", { exact: true });
const parallel = (page: Page) =>
  page.getByLabel("中文译文阅读区域", { exact: true });
const panel = (page: Page) =>
  page.getByRole("complementary", { name: "句子翻译", exact: true });
const mode = (page: Page) => page.getByLabel("译文显示方式", { exact: true });
const passage = (page: Page, id: string) =>
  parallel(page).locator(`[data-sentence-id="${id}"]`);
const stroke = (page: Page, key: string) =>
  page.getByRole("button", { name: key, exact: true });
const detail = (page: Page, document: number, id: string) =>
  invoke<SentenceTranslation>(page, "read_local_translation", {
    request: { action: "sentence", document, id },
  });
const packet = (page: Page, document: number, number: number) =>
  invoke<BilingualPage>(page, "read_local_translation", {
    request: { action: "page", document, page: number },
  });
const pageNumber = (page: Page) => page.getByLabel("页码", { exact: true });

async function open(page: Page, id: number) {
  await page.goto(`http://tauri.localhost/#reader/${id}`);
  await expect(mode(page)).toBeEnabled({ timeout: 16_000 });
}

async function go(page: Page, number: number) {
  const input = pageNumber(page);
  await input.fill(String(number));
  await input.press("Enter");
  await expect(input).toHaveValue(String(number));
  await expect(
    source(page).locator(`[data-page-number="${number}"] .textLayer`).first(),
  ).toBeAttached({ timeout: 12_000 });
}

async function point(page: Page, line: string, word: string, number = 1) {
  const span = source(page)
    .locator(
      `[data-page-number="${number}"] .textLayer span[role="presentation"]`,
    )
    .filter({ hasText: line })
    .first();
  await span.scrollIntoViewIfNeeded();
  return span.evaluate((node, text) => {
    const range = document.createRange();
    const offset = node.textContent!.indexOf(text);
    if (offset < 0)
      throw new Error(`Word missing from PDF text layer: ${text}`);
    range.setStart(node.firstChild!, offset);
    range.setEnd(node.firstChild!, offset + text.length);
    const bounds = range.getBoundingClientRect();
    return {
      x: bounds.left + bounds.width / 2,
      y: bounds.top + bounds.height / 2,
    };
  }, word);
}

async function visible(locator: ReturnType<typeof passage>) {
  await expect(locator).toBeVisible();
  await expect(locator).toBeInViewport();
}

function percentiles(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    samples: samples.length,
    p50: sorted[Math.floor((samples.length - 1) * 0.5)],
    p95: sorted[Math.floor((samples.length - 1) * 0.95)],
  };
}

test("发布版双击查句、双向定位、离线恢复和大型翻译版面", async () => {
  const dpi = Number(process.env.ENGLISHREADER_EXPECT_WINDOW_DPI ?? "96");
  const key = "reader-fixture-" + randomBytes(18).toString("hex");
  const mock = await startMock(key);
  mock.options.translateSentence = (batch, id, english) => {
    const references =
      english.match(/\b\d+(?:\.\d+)+\b|[+−-]\s*π\s*[/⁄∕]\s*\d+/g) ?? [];
    const text = english.includes("Translation length")
      ? "中文测试段落用于检验两侧版面长度不同。".repeat(28)
      : "用于本地索引校验。";
    return `测试译文 ${batch.batch}/${id}。${text}${references.join(" ")}`;
  };
  await mkdir(output, { recursive: true });
  const metrics: Record<string, unknown> = { dpi };
  let app = await launch();
  const initial = await ai<{ profile: Profile }>(app.page, "settings");
  const previous = await dbQuery<[string][]>(
    app.db,
    "SELECT value FROM app_metadata WHERE key='ai_profile'",
  );
  const ids: number[] = [];
  let mockClosed = false;
  try {
    let { page } = app;
    const measured = Number(
      (
        await ps(
          `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class NativeDpi { [DllImport("user32")] public static extern uint GetDpiForWindow(IntPtr h); }'; [NativeDpi]::GetDpiForWindow((Get-Process -Id ${app.pid}).MainWindowHandle)`,
        )
      ).stdout.trim(),
    );
    expect(measured).toBe(dpi);
    expect(await page.evaluate(() => devicePixelRatio)).toBe(dpi / 96);
    const profile = {
      ...initial.profile,
      baseUrl: mock.baseUrl,
      localHttp: true,
      model: "reading-fixture",
      parallel: 3,
      timeoutSeconds: 10,
      retries: 2,

      jsonMode: false,
      jsonSchema: false,
      disableThinking: false,
    };
    await ai(page, "save", { profile, key, delete: false });
    const files = dpi === 96 ? samples : samples.slice(0, 1);
    ids.push(
      ...(await importFiles(
        app,
        files.map((path) => resolve(path)),
      )),
    );
    const [book, mixed, paper, dense, large] = ids;
    expect(book).toBeTruthy();
    const doc = book!;
    const indexes = await Promise.all(ids.map((id) => indexed(page, id)));
    const quotes = await Promise.all(ids.map((id) => enqueue(page, id)));
    const jobs = await Promise.all(
      ids.map((id, n) =>
        state(
          page,
          id,
          quotes[n]!.quote.scope.scanPages.length ||
            quotes[n]!.quote.scope.unreadable
            ? "partial"
            : "complete",
          165_000,
        ),
      ),
    );
    metrics.fixtures = files.map((file, n) => ({
      file,
      pages: indexes[n]?.pages,
      state: jobs[n]?.state,
    }));
    const beforeReading = mock.stats.total;
    metrics.mockSetupRequests = beforeReading;
    const p1 = await packet(page, doc, 1);
    const p2 = await packet(page, doc, 2);
    const p3 = await packet(page, doc, 3);
    const p4 = await packet(page, doc, 4);
    const p5 = await packet(page, doc, 5);
    const paragraphs = (await index(page, doc, 1, 5)).paragraphs;
    function find(text: string, startPage: number) {
      for (const paragraph of paragraphs) {
        const match = paragraph.sentences.find(
          (item) =>
            item.pageFrom === startPage &&
            paragraph.text.slice(item.from, item.to).includes(text),
        );
        if (match) return match;
      }
      throw new Error(`Missing indexed sentence: ${text}`);
    }
    const reed = find("Dr. Reed", 1);
    const cruz = find("Mr. Cruz", 1);
    const wrapped = find("state-of-the-art", 1);
    const crossed = find("This cross-page", 2);
    const leftColumn = find("Left gamma", 2);
    const rightColumn = find("Right gamma", 2);
    const repetition1 = find("The exact same sentence", 4);
    const repetition2 = find("The exact same sentence", 5);
    const inlineFormula = find("The result follows the equation", 4);
    expect(p1.paragraphs.map((item) => item.kind)).toEqual(
      expect.arrayContaining([
        "title",
        "heading",
        "caption",
        "table",
        "footnote",
        "formula",
      ]),
    );
    expect(
      p2.paragraphs.flatMap((item) => item.sentences).map((item) => item.id),
    ).toContain(crossed.id);
    expect(
      p3.paragraphs.flatMap((item) => item.sentences).map((item) => item.id),
    ).not.toContain(crossed.id);
    const cachedFirst = p4.paragraphs
      .flatMap((item) => item.sentences)
      .find((item) => item.id === repetition1.id);
    const cachedSecond = p5.paragraphs
      .flatMap((item) => item.sentences)
      .find((item) => item.id === repetition2.id);
    expect(cachedFirst?.translation).toContain("测试译文");
    expect(cachedSecond?.translation).not.toBe(cachedFirst?.translation);

    await open(page, doc);
    await expect(mode(page)).toHaveValue("original");
    const word = await point(page, "Dr. Reed measured", "measured");
    await page.mouse.click(word.x, word.y);
    const dictionary = page.getByRole("dialog", { name: "单词释义" });
    await expect(
      dictionary.getByRole("heading", { name: "本地英汉词典" }),
    ).toBeVisible();
    await page.evaluate(() => {
      const record = { first: 0, second: 0, display: 0, render: 0, clicks: 0 };
      Object.assign(window, { readerTiming: record });
      const listen = (event: MouseEvent) => {
        if (!(event.target as Element).closest(".pdf-scroll")) return;
        if (event.type === "mousedown" && event.detail === 1)
          record.first = performance.now();
        if (event.type === "click" && event.detail === 2) {
          record.second = performance.now();
          record.clicks++;
        }
      };
      document.addEventListener("mousedown", listen, true);
      document.addEventListener("click", listen, true);
      const render = new MutationObserver(() => {
        if (
          !record.second ||
          !document.querySelector("[data-sentence-translation]")
        )
          return;
        record.display = performance.now();
        const measured = performance
          .getEntriesByName("reader-sentence-local")
          .at(-1);
        record.render = measured
          ? record.display - measured.startTime - measured.duration
          : 0;
        render.disconnect();
      });
      render.observe(document.body, { subtree: true, childList: true });
    });
    await page.mouse.dblclick(word.x, word.y, { delay: 65 });
    await expect(panel(page).locator("[data-original-sentence]")).toHaveText(
      "Dr. Reed measured e.g. a 3.14 ratio (see Fig. 1).",
    );
    await expect(
      panel(page).locator(`[data-sentence-translation="${reed.id}"]`),
    ).toContainText("测试译文");
    await expect(dictionary).toHaveCount(0);
    const clock = await page.evaluate(
      () =>
        (
          window as unknown as {
            readerTiming: {
              first: number;
              second: number;
              display: number;
              render: number;
              clicks: number;
            };
          }
        ).readerTiming,
    );
    metrics.interaction = {
      secondClickMs: clock.display - clock.second,
      fullDoubleClickMs: clock.display - clock.first,
      renderMs: clock.render,
      clickPairs: clock.clicks,
    };
    expect(clock.first).toBeGreaterThan(0);
    expect(clock.second).toBeGreaterThanOrEqual(clock.first);
    expect(clock.display).toBeGreaterThanOrEqual(clock.second);

    const show = async (id: string, line: string, word: string, number = 1) => {
      const position = await point(page, line, word, number);
      await page.mouse.dblclick(position.x, position.y);
      await expect(
        panel(page).locator(`[data-sentence-translation="${id}"]`),
      ).toContainText("测试译文");
      await expect(page.getByRole("dialog", { name: "单词释义" })).toHaveCount(
        0,
      );
    };
    const old = await detail(page, doc, reed.id);
    expect(old.next).toBe(cruz.id);
    await stroke(page, "下一句").click();
    await expect(
      panel(page).locator(`[data-sentence-translation="${cruz.id}"]`),
    ).toBeVisible();
    await stroke(page, "上一句").click();
    await expect(
      panel(page).locator(`[data-sentence-translation="${reed.id}"]`),
    ).toBeVisible();
    await stroke(page, "复制中英文").click();
    await expect(panel(page).getByText("已复制。")).toBeVisible();
    const clipboard = (
      await ps(
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw",
      )
    ).stdout;
    expect(clipboard).toContain("Dr. Reed measured");
    expect(clipboard).toContain("测试译文");
    await page.screenshot({
      path: join(output, `windows-${dpi}-original.png`),
    });
    const separator = page.getByRole("separator", {
      name: "调整右侧阅读区宽度",
    });
    const rightWidth = await separator.getAttribute("aria-valuenow");
    const handle = (await separator.boundingBox())!;
    await page.mouse.move(
      handle.x + handle.width / 2,
      handle.y + handle.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(handle.x - 35, handle.y + handle.height / 2, {
      steps: 4,
    });
    await page.mouse.up();
    await expect(separator).not.toHaveAttribute("aria-valuenow", rightWidth!);
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);

    const underlines = page.locator('[data-mark="sentence"] path');
    const rotations: { zoom: number; rotation: number }[] = [];
    for (const zoom of [75, 100, 150, 200]) {
      const field = page.getByLabel("缩放百分比");
      await field.fill(String(zoom));
      await field.press("Enter");
      await expect(field).toHaveValue(String(zoom));
      for (const rotation of [0, 90, 180, 270]) {
        await show(reed.id, "Dr. Reed measured", "measured");
        const path = underlines.first();
        await expect(path).toHaveAttribute("d", /c .+ s /);
        await expect(path).toHaveCSS("fill", "none");
        await expect
          .poll(() =>
            path.evaluate((node) => {
              const matrix = (node as SVGPathElement).getCTM();
              if (!matrix) return -1;
              return (
                (Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI) +
                  360) %
                360
              );
            }),
          )
          .toBe(rotation);
        expect(
          await page.evaluate(() => window.getSelection()?.isCollapsed),
        ).toBe(true);
        rotations.push({ zoom, rotation });
        await stroke(page, "关闭句子翻译").click();
        await stroke(page, "顺时针旋转").click();
      }
    }
    metrics.rotations = rotations;
    await page.getByLabel("页面适应方式").selectOption("page-fit");
    await show(wrapped.id, "mation retrieval", "retrieval");
    await expect(panel(page).locator("[data-original-sentence]")).toContainText(
      "retrieval",
    );
    expect(await underlines.count()).toBeGreaterThan(1);
    const firstClick = await point(page, "Dr. Reed measured", "Reed");
    const newestClick = await point(page, "Mr. Cruz asked", "Cruz");
    await page.mouse.dblclick(firstClick.x, firstClick.y);
    await page.mouse.dblclick(newestClick.x, newestClick.y);
    await expect(
      panel(page).locator(`[data-sentence-translation="${cruz.id}"]`),
    ).toBeVisible();
    await expect(dictionary).toHaveCount(0);
    await page.keyboard.press("Escape");
    const left = await point(page, "Dr. Reed measured", "Dr");
    const right = await point(page, "Dr. Reed measured", "Fig");
    await page.mouse.move(left.x, left.y);
    await page.mouse.down();
    await page.mouse.move(right.x, right.y, { steps: 12 });
    await page.mouse.up();
    await expect
      .poll(() => page.evaluate(() => getSelection()?.toString()))
      .toContain("Reed measured");
    await page.keyboard.press("Control+c");
    expect((await ps("Get-Clipboard -Raw")).stdout).toContain("Reed measured");
    await expect(dictionary).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);
    await go(page, 2);
    await show(rightColumn.id, "Right gamma discusses", "gamma", 2);
    await show(leftColumn.id, "Left gamma summarizes", "gamma", 2);
    await show(crossed.id, "This cross-page sentence", "sentence", 2);
    await expect(panel(page).locator("[data-original-sentence]")).toContainText(
      "next page using a stable location",
    );
    await expect(panel(page).getByText(/第 2–3 页/)).toBeVisible();
    await expect(
      page.locator('[data-mark="sentence"] [data-mark-page="2"]').first(),
    ).toBeAttached();
    await expect(
      page.locator('[data-mark="sentence"] [data-mark-page="3"]').first(),
    ).toBeAttached();
    await page.screenshot({
      path: join(output, `windows-${dpi}-cross-page.png`),
    });
    await go(page, 4);
    await show(
      inlineFormula.id,
      "The result follows the equation",
      "equation",
      4,
    );
    await expect(panel(page).locator("[data-original-sentence]")).toContainText(
      "E = mc²",
    );
    await go(page, 2);
    await show(crossed.id, "This cross-page sentence", "sentence", 2);
    const begin = performance.now();
    await mode(page).selectOption("bilingual");
    await visible(passage(page, crossed.id));
    metrics.firstBilingualMs = performance.now() - begin;
    await expect(pageNumber(page)).toHaveValue("2");
    await page.getByLabel("同步滚动").uncheck();
    await go(page, 1);
    await expect(pageNumber(page)).toHaveValue("1");
    await page.evaluate(() =>
      performance.clearMeasures("reader-sentence-local"),
    );
    const fromChinese = performance.now();
    await passage(page, crossed.id).click();
    await expect(passage(page, crossed.id)).toHaveAttribute(
      "data-current",
      "true",
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => performance.getEntriesByName("reader-sentence-local").length,
        ),
      )
      .toBe(1);
    await expect(pageNumber(page)).toHaveValue("2");
    await expect(
      source(page)
        .locator('[data-page-number="2"] .textLayer span[role="presentation"]')
        .filter({ hasText: "This cross-page sentence" })
        .first(),
    ).toBeInViewport();
    metrics.chineseToEnglishMs = performance.now() - fromChinese;
    await page.screenshot({
      path: join(output, `windows-${dpi}-bilingual.png`),
    });
    await page.getByLabel("同步滚动").check();
    const windowCommand = (command: string) =>
      ps(
        `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class ReaderWindow { [DllImport("user32")] public static extern bool ShowWindow(IntPtr h,int command); [DllImport("user32")] public static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int width,int height,uint flags); }'; $window=(Get-Process -Id ${app.pid}).MainWindowHandle; ${command}`,
      );
    if (dpi === 96) {
      await windowCommand("[void][ReaderWindow]::ShowWindow($window,3)");
      await expect(
        page.getByRole("complementary", { name: "中英对照译文" }),
      ).toBeVisible();
      await windowCommand(
        "[void][ReaderWindow]::ShowWindow($window,9); [void][ReaderWindow]::SetWindowPos($window,[IntPtr]::Zero,60,60,755,610,4)",
      );
      await expect
        .poll(() => source(page).evaluate((node) => node.clientWidth))
        .toBeGreaterThan(175);
      await expect
        .poll(() =>
          source(page).evaluate((node) => {
            const canvasPage = node.querySelector<HTMLElement>(
              ".page[data-page-number='2']",
            );
            return canvasPage
              ? Math.round(canvasPage.getBoundingClientRect().width) <=
                  node.clientWidth + 2
              : false;
          }),
        )
        .toBe(true);
      await page.screenshot({ path: join(output, "windows-96-narrow.png") });
      await windowCommand(
        "[void][ReaderWindow]::SetWindowPos($window,[IntPtr]::Zero,10,10,1096,759,4)",
      );
    }
    await stroke(page, "目录").click();
    await stroke(page, "Second occurrence").click();
    await expect(pageNumber(page)).toHaveValue("5");
    await visible(passage(page, repetition2.id));
    await stroke(page, "添加书签").click();
    await go(page, 4);
    await visible(passage(page, repetition1.id));
    await go(page, 5);
    await visible(passage(page, repetition2.id));
    await page.getByLabel("同步滚动").uncheck();
    await go(page, 4);
    const fromEnglish = performance.now();
    const repeat = await point(page, "The exact same sentence", "same", 4);
    await page.mouse.dblclick(repeat.x, repeat.y);
    await expect(passage(page, repetition1.id)).toHaveAttribute(
      "data-current",
      "true",
    );
    await visible(passage(page, repetition1.id));
    metrics.englishToChineseMs = performance.now() - fromEnglish;
    await page.getByLabel("同步滚动").check();
    await stroke(page, "书签").click();
    await stroke(page, "第 5 页").click();
    await expect(pageNumber(page)).toHaveValue("5");
    await visible(passage(page, repetition2.id));
    await passage(page, repetition2.id).click();
    await expect(passage(page, repetition2.id)).toHaveAttribute(
      "data-current",
      "true",
    );
    await expect(pageNumber(page)).toHaveValue("5");
    await expect(panel(page)).toHaveCount(0);

    await parallel(page).hover();
    await page.mouse.wheel(0, -900);
    await expect
      .poll(async () => Number(await pageNumber(page).inputValue()))
      .toBeLessThan(5);
    const synchronizedPage = await pageNumber(page).inputValue();
    await expect
      .poll(() => pageNumber(page).inputValue(), { intervals: [200, 300] })
      .toBe(synchronizedPage);
    await page.getByLabel("同步滚动").uncheck();
    const synchronizedOff = await parallel(page).evaluate(
      (node) => node.scrollTop,
    );
    await go(page, 5);
    expect(await parallel(page).evaluate((node) => node.scrollTop)).toBe(
      synchronizedOff,
    );
    await parallel(page).hover();
    await page.mouse.wheel(0, synchronizedOff > 205 ? -200 : 200);
    await expect
      .poll(() => parallel(page).evaluate((node) => node.scrollTop))
      .not.toBe(synchronizedOff);
    await expect(pageNumber(page)).toHaveValue("5");
    await page.getByLabel("中文字号").selectOption("22");
    await page.getByLabel("阅读模式", { exact: true }).selectOption("single");
    await go(page, 4);
    await mode(page).selectOption("original");
    await expect(pageNumber(page)).toHaveValue("4");
    await mode(page).selectOption("bilingual");
    await expect(
      parallel(page).locator("[data-parallel-page='4']"),
    ).toBeInViewport();
    const cache: number[] = [];
    for (let i = 0; i < 40; i++) {
      const start = performance.now();
      await detail(
        page,
        doc,
        [reed.id, crossed.id, repetition1.id, repetition2.id][i % 4]!,
      );
      cache.push(performance.now() - start);
    }
    metrics.cacheIpcMs = percentiles(cache);

    if (mixed && paper && dense && large) {
      expect((await packet(page, mixed, 4)).scanned).toBe(true);
      await page.goto(`http://tauri.localhost/#reader/${mixed}`);
      await expect(
        page.getByRole("link", { name: "预览原始 PDF" }),
      ).toBeVisible();
      await open(page, dense);
      await mode(page).selectOption("bilingual");
      await expect(
        parallel(page)
          .getByText(/测试译文/)
          .first(),
      ).toBeVisible();
      await expect(
        parallel(page).locator(`[data-sentence-id="${repetition1.id}"]`),
      ).toHaveCount(0);
      if ((await packet(page, paper, 1)).paragraphs.length)
        expect(
          (await packet(page, paper, 1)).paragraphs.some((item) =>
            item.sentences.some((item) => item.translation),
          ),
        ).toBe(true);
      const finish = await sampleWorkingSet(app.pid);
      try {
        await open(page, large);
        const begin = performance.now();
        await mode(page).selectOption("bilingual");
        await expect(
          parallel(page)
            .getByText(/测试译文/)
            .first(),
        ).toBeVisible();
        metrics.largeFirstBilingualMs = performance.now() - begin;
        const mounts = [];
        for (const number of [1, 72, 180, 300, 360, 12, 110, 310]) {
          await go(page, number);
          await expect(
            parallel(page)
              .locator(`[data-parallel-page="${number}"] .parallel-passage`)
              .first(),
          ).toBeVisible();
          mounts.push(
            await parallel(page).locator(".parallel-passage").count(),
          );
          expect(
            await parallel(page).locator(".parallel-page-content").count(),
          ).toBeLessThan(35);
        }
        metrics.mountedPassages = mounts;
        const frames = await source(page).evaluate(
          (node) =>
            new Promise<number[]>((resolve) => {
              const values: number[] = [];
              let previous = performance.now();
              function step(now: number) {
                values.push(now - previous);
                previous = now;
                node.scrollTop += 27;
                if (values.length < 120) requestAnimationFrame(step);
                else resolve(values.slice(1));
              }
              requestAnimationFrame(step);
            }),
        );
        metrics.scrollFrameMs = percentiles(frames);
        for (let i = 0; i < 8; i++) {
          await mode(page).selectOption("original");
          await mode(page).selectOption("bilingual");
          await expect(
            parallel(page).locator(".parallel-passage").first(),
          ).toBeVisible();
        }
      } finally {
        metrics.largeWorkingSet = await finish();
      }
      await open(page, doc);
    }
    await expect(mode(page)).toHaveValue("bilingual");
    await expect(page.getByLabel("同步滚动")).not.toBeChecked();
    await expect(page.getByLabel("中文字号")).toHaveValue("22");
    await expect(pageNumber(page)).toHaveValue("4");
    const savedWidths = await separator.getAttribute("aria-valuenow");
    await stroke(page, "切换左侧导航").click();
    await expect(stroke(page, "切换左侧导航")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(mock.stats.total - beforeReading).toBe(0);
    await ai(page, "save", {
      profile: { ...profile, model: "changed-after-translation" },
      key: null,
      delete: true,
    });
    await mock.close();
    mockClosed = true;
    await stop(app);
    app = await launch();
    page = app.page;
    await open(page, doc);
    await expect(mode(page)).toHaveValue("bilingual");
    await expect(page.getByLabel("同步滚动")).not.toBeChecked();
    await expect(page.getByLabel("中文字号")).toHaveValue("22");
    await expect(page.getByLabel("阅读模式", { exact: true })).toHaveValue(
      "single",
    );
    await expect(pageNumber(page)).toHaveValue("4");
    await expect(
      page.getByRole("separator", { name: "调整右侧阅读区宽度" }),
    ).toHaveAttribute("aria-valuenow", savedWidths!);
    await expect(stroke(page, "切换左侧导航")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(
      parallel(page).locator("[data-parallel-page='4']"),
    ).toBeInViewport();
    await mode(page).selectOption("original");
    await go(page, 1);
    await show(reed.id, "Dr. Reed measured", "measured");
    const again = await point(page, "Dr. Reed measured", "measured");
    await page.mouse.click(again.x, again.y);
    await expect(page.getByRole("dialog", { name: "单词释义" })).toBeVisible();
    await expect(
      page.getByRole("region", { name: "AI 当前语境释义" }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    const changed = execFileSync("python", [
      "-c",
      "import sqlite3,sys; db=sqlite3.connect(sys.argv[1], timeout=5); result=db.execute(\"UPDATE translation_sources SET source_hash='fixture-invalid' WHERE id=? AND job_id IN (SELECT id FROM translation_jobs WHERE document_id=?)\", (sys.argv[2], int(sys.argv[3]))); assert result.rowcount == 1; db.commit()",
      app.db,
      reed.id,
      String(doc),
    ]);
    expect(changed.toString()).toBe("");
    const stale = await detail(page, doc, reed.id);
    expect(stale.translation).toBeNull();
    const missing = await point(page, "Dr. Reed measured", "Reed");
    await page.mouse.dblclick(missing.x, missing.y);
    await expect(panel(page).getByText(/该句的本地译文不可用/)).toBeVisible();
    await expect(
      panel(page).getByRole("link", { name: "查看翻译任务" }),
    ).toHaveAttribute("href", `#translation/${doc}`);
    expect(mock.stats.total - beforeReading).toBe(0);
    metrics.additionalApiRequests = mock.stats.total - beforeReading;
  } catch (error) {
    await app.page
      .screenshot({ path: join(output, `windows-${dpi}-failure.png`) })
      .catch(() => {});
    throw error;
  } finally {
    await writeFile(
      join(output, `metrics-${dpi}.json`),
      JSON.stringify(metrics, null, 2),
    );
    for (const id of ids)
      await invoke(app.page, "delete_document", { id }).catch(() => {});
    await restore(app, initial.profile, previous[0]?.[0], mock.baseUrl).catch(
      () => {},
    );
    await stop(app).catch(() => {});
    if (!mockClosed) await mock.close();
  }
});
