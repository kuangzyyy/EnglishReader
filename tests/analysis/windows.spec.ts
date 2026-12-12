import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium, expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import type {
  AnalysisStats,
  PageIndex,
} from "../../src/features/analysis/types";
import {
  describe,
  resolveIndexedText,
} from "../../src/features/analysis/lookup";

const exec = promisify(execFile);
const stage = resolve(".tmp/pdf-stage2");
const output = resolve("test-results/phase-2");
const exe = resolve(
  process.env.ENGLISHREADER_TEST_EXE ??
    "src-tauri/target/release/englishreader.exe",
);
const endpoint = "http://127.0.0.1:9224";
const powershell = (command: string) =>
  exec("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    command,
  ]);
type App = { browser: Browser; page: Page; pid: number };

async function invoke<T>(
  page: Page,
  command: string,
  args: Record<string, unknown> = {},
) {
  return page.evaluate(
    ([name, payload]) => {
      const tauri = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke(
              name: string,
              payload: Record<string, unknown>,
            ): Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      return tauri.invoke(name, payload);
    },
    [command, args] as const,
  ) as Promise<T>;
}

function analysis<T>(
  page: Page,
  action: string,
  extra: Record<string, unknown> = {},
) {
  return invoke<T>(page, "parse_analysis", { request: { action, ...extra } });
}

async function start(dpr?: number): Promise<App> {
  const flags = [
    "--remote-debugging-port=9224",
    "--remote-debugging-address=127.0.0.1",
    '--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE tauri.localhost, EXCLUDE ipc.localhost"',
  ];
  if (dpr) flags.push(`--force-device-scale-factor=${dpr}`);
  const child = spawn(exe, [], {
    stdio: "ignore",
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: flags.join(" "),
    },
  });
  const pid = child.pid!;
  try {
    await expect
      .poll(
        async () => {
          try {
            const targets = (await (
              await fetch(endpoint + "/json/list")
            ).json()) as { url: string }[];
            return targets.some(({ url }) =>
              /^https?:\/\/tauri\.localhost\//.test(url),
            );
          } catch {
            return false;
          }
        },
        { timeout: 20000 },
      )
      .toBe(true);
    const browser = await chromium.connectOverCDP(endpoint, {
      noDefaults: true,
    });
    const context = browser.contexts()[0]!;
    await context.route(
      /^https?:\/\/(?!tauri\.localhost\/|ipc\.localhost\/)/,
      (route) => route.abort(),
    );
    const page = context.pages()[0] ?? (await context.waitForEvent("page"));
    await page.waitForURL(/^https?:\/\/tauri\.localhost\//);
    await expect(
      page.getByRole("heading", { name: "本地书架", exact: true }),
    ).toBeVisible();
    const { stdout } = await powershell(
      `(Get-Process -Id ${pid}).MainWindowHandle`,
    );
    expect(Number(stdout.trim())).toBeGreaterThan(0);
    return { browser, page, pid };
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function close(app: App) {
  try {
    if (await alive(app.pid)) {
      await powershell(
        `$process = Get-Process -Id ${app.pid} -ErrorAction SilentlyContinue; if ($process) { [void]$process.CloseMainWindow() }`,
      );
      await expect.poll(() => alive(app.pid), { timeout: 12000 }).toBe(false);
    }
  } finally {
    await app.browser.close().catch(() => {});
  }
  await expect
    .poll(
      async () => {
        try {
          return (await fetch(endpoint + "/json/version")).ok;
        } catch {
          return false;
        }
      },
      { timeout: 12000 },
    )
    .toBe(false);
}

async function pick(app: App, files: string[], button = "导入 PDF") {
  const list = join(output, "native-files.json");
  await writeFile(list, JSON.stringify(files));
  await app.page.getByRole("button", { name: button, exact: true }).click();
  await exec(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      resolve("tests/windows/native-picker.ps1"),
      "-AppProcessId",
      String(app.pid),
      "-FileList",
      list,
      ...(button === "导出 JSON" ? ["-Save"] : []),
    ],
    { timeout: 16000 },
  );
}

interface TestBook {
  id: number;
  fileName: string;
  title: string;
}
async function book(page: Page, file: string) {
  let item: TestBook | undefined;
  await expect
    .poll(
      async () => {
        item = (await invoke<TestBook[]>(page, "list_documents")).find(
          (doc) => doc.fileName === file,
        );
        return Boolean(item);
      },
      { timeout: 15000 },
    )
    .toBe(true);
  return item!;
}

async function state(page: Page, id: number) {
  return (await analysis<AnalysisStats[]>(page, "statuses")).find(
    (job) => job.id === id,
  );
}

async function ready(
  page: Page,
  id: number,
  expected: "ready" | "scan" = "ready",
) {
  let value: AnalysisStats | undefined;
  await expect
    .poll(
      async () => {
        value = await state(page, id);
        return value?.status;
      },
      { timeout: 60000 },
    )
    .toBe(expected);
  return value!;
}

async function inspect(page: Page, id: number, start: number, end: number) {
  return analysis<PageIndex>(page, "export", { id, start, end });
}

async function dpi(pid: number) {
  const { stdout } = await powershell(
    `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class TestDpi { [DllImport("user32")] public static extern uint GetDpiForWindow(IntPtr h); }'; [TestDpi]::GetDpiForWindow((Get-Process -Id ${pid}).MainWindowHandle)`,
  );
  return Number(stdout.trim());
}

async function openDebug(page: Page, id: number) {
  await page.locator(`a[href="#reader/${id}"]`).click();
  await page.getByRole("link", { name: "预览原始 PDF" }).click();
  await expect(page.locator(".pdfViewer .page canvas").first()).toBeVisible();
  await page.keyboard.press("Control+Alt+i");
  await expect(page.getByRole("heading", { name: "解析调试" })).toBeVisible();
  await expect(page.locator(".analysis-overlay span").first()).toBeVisible();
}

async function position(
  page: Page,
  anchor: string,
  fragment: string = anchor,
  last = false,
) {
  const span = page
    .locator('.textLayer span[role="presentation"]')
    .filter({ hasText: anchor })
    .first();
  await span.scrollIntoViewIfNeeded();
  await span.evaluate((element) =>
    element.scrollIntoView({ block: "center", inline: "center" }),
  );
  return span.evaluate(
    (element, { word, last }) => {
      const text = element.firstChild!;
      const start = last
        ? text.textContent!.lastIndexOf(word)
        : text.textContent!.indexOf(word);
      if (start < 0) throw new Error("Missing visible text fragment");
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + word.length);
      const rect = range.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, onTextLayer: Boolean(hit?.closest(".textLayer")) };
    },
    { word: fragment, last },
  );
}

async function clickWord(
  page: Page,
  anchor: string,
  fragment: string,
  expected = fragment,
  last = false,
  id?: string,
) {
  const { x, y, onTextLayer } = await position(page, anchor, fragment, last);
  expect(onTextLayer, `PDF target ${fragment} at ${x},${y}`).toBe(true);
  const updated = page.locator("[data-hit-sample]");
  const previous = (await updated.count())
    ? await updated.getAttribute("data-hit-sample")
    : null;
  await page.mouse.click(x, y);
  await expect(page.locator("[data-analysis-hit=word]")).toHaveText(expected);
  if (previous)
    await expect(updated).not.toHaveAttribute("data-hit-sample", previous);
  if (id)
    await expect(page.locator("[data-analysis-id]")).toHaveAttribute(
      "data-analysis-id",
      id,
    );
  return page.locator("[data-analysis-id]").getAttribute("data-analysis-id");
}

async function workspaceData(page: Page) {
  await page.getByRole("link", { name: "软件设置" }).click();
  const path = await page.getByRole("definition").nth(2).innerText();
  await page.getByRole("link", { name: "本地书架" }).click();
  return join(path, "database", "englishreader.sqlite3");
}

async function database<T>(file: string, code: string) {
  const { stdout } = await exec("python", [
    "-c",
    "import json, pathlib, sqlite3, sys; db=sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+'?mode=ro',uri=True); " +
      code,
    file,
  ]);
  return JSON.parse(stdout) as T;
}

async function clean(page: Page, db: string, files: string[]) {
  const hashes = await Promise.all(
    files.map(async (name) =>
      createHash("sha256")
        .update(await readFile(name))
        .digest("hex"),
    ),
  );
  const owned = await database<[number, string][]>(
    db,
    "print(json.dumps(db.execute('SELECT id,sha256 FROM documents').fetchall()))",
  );
  for (const [id, hash] of owned)
    if (hashes.includes(hash)) await invoke(page, "delete_document", { id });
  await page.reload();
}

function allocatedBytes(db: string) {
  return database<number>(
    db,
    'print(db.execute("SELECT (page_count-freelist_count)*page_size FROM pragma_page_count,pragma_freelist_count,pragma_page_size").fetchone()[0])',
  );
}

async function memory(pid: number) {
  const { stdout } = await powershell(
    `$all=@(Get-CimInstance Win32_Process); $ids=@(${pid}); do {$previous=$ids.Count; $ids=@($ids+@($all | Where-Object ParentProcessId -in $ids | ForEach-Object ProcessId) | Sort-Object -Unique)} while($ids.Count -gt $previous); (Get-Process -Id $ids -ErrorAction SilentlyContinue | Measure-Object -Sum WorkingSet64).Sum`,
  );
  return Number(stdout.trim());
}

test("local analysis, reference audit, geometry, DPI, and persistent batch recovery", async () => {
  await mkdir(output, { recursive: true });
  const synthetic = join(stage, "analysis-layout.pdf");
  const acl = join(stage, "references", "acl-2024.pdf");
  const calculus = join(stage, "references", "calculus-checked.pdf");
  const large = resolve(".tmp/pdf-fixtures/large-360.pdf");
  const scan = resolve(".tmp/pdf-fixtures/scan.pdf");
  const files = [synthetic, acl, calculus, large, scan];
  let app = await start();
  let { page } = app;
  const measurement: Record<string, unknown> = {};
  const expectedDpi = Number(process.env.ENGLISHREADER_EXPECT_WINDOW_DPI) || 0;
  try {
    const db = await workspaceData(page);
    await clean(page, db, files);
    await pick(app, [synthetic, acl, calculus, scan]);
    const sample = await book(page, "analysis-layout.pdf");
    await ready(page, sample.id);
    const scanBook = await book(page, "scan.pdf");
    await ready(page, scanBook.id, "scan");
    expect((await inspect(page, scanBook.id, 1, 1)).paragraphs).toEqual([]);
    await expect(page.locator("[data-analysis-status=scan]")).toContainText(
      "无文本索引",
    );
    const raw = await inspect(page, sample.id, 1, 4);
    const truth = JSON.parse(
      await readFile(join(stage, "analysis-truth.json"), "utf8"),
    ) as {
      order: string[];
      sentences: string[];
      words: string[];
      hits: { page: number; text: string; y: number }[];
    };
    const corpus = raw.paragraphs.map((p) => p.text).join(" ");
    let last = -1;
    for (const anchor of truth.order) {
      const offset = corpus.indexOf(anchor);
      expect(offset, anchor).toBeGreaterThan(last);
      last = offset;
    }
    const sentences = raw.paragraphs.flatMap((p) =>
      p.sentences.map((s) => p.text.slice(s.from, s.to)),
    );
    for (const text of truth.sentences) expect(sentences).toContain(text);
    const indexed = raw.paragraphs.flatMap((p) =>
      p.words.map((w) => ({
        id: w.id,
        text: p.text.slice(w.from, w.to),
        word: w,
        paragraph: p,
      })),
    );
    for (const word of truth.words)
      expect(
        indexed.some((w) => w.text === word),
        word,
      ).toBe(true);
    expect(
      new Set(indexed.filter((w) => w.text === "approach").map((w) => w.id))
        .size,
    ).toBe(2);
    const information = indexed.find((w) => w.text === "information")!;
    const sourceMap = new Map(raw.raw.map((p) => [p.page, p]));
    for (const hit of truth.hits) {
      const occurrences = indexed.filter((word) => word.text === hit.text);
      expect(occurrences.length, hit.text).toBeGreaterThan(0);
      for (const occurrence of occurrences)
        expect(
          describe(
            occurrence.paragraph,
            occurrence.word,
            sourceMap,
          ).regions.some(
            ({ page, box }) =>
              page === hit.page && box[1] <= hit.y && box[3] >= hit.y,
          ),
          hit.text,
        ).toBe(true);
    }
    const encoded = describe(
      information.paragraph,
      information.word,
      sourceMap,
    );
    expect(encoded.original).toBe("infor-\nmation");
    expect(encoded.regions).toHaveLength(2);
    const cross = raw.paragraphs.find(
      (p) => p.pageFrom === 2 && p.pageTo === 3,
    )!;
    expect(cross).toBeTruthy();
    expect(
      describe(cross, cross.sentences[0]!, sourceMap).regions.map(
        (r) => r.page,
      ),
    ).toEqual([2, 3]);
    for (const kind of [
      "header",
      "footer",
      "abstract",
      "table",
      "caption",
      "footnote",
      "formula",
      "reference",
    ])
      expect(
        raw.paragraphs.some((p) => p.kind === kind),
        kind,
      ).toBe(true);
    expect(raw.raw.find((p) => p.page === 4)?.items).toEqual([]);
    expect(
      raw.paragraphs.find((p) => p.id === information.paragraph.id)?.source
        .length,
    ).toBeGreaterThan(1);

    const anchors = JSON.parse(
      await readFile(
        resolve("tests/fixtures/analysis-reference-anchors.json"),
        "utf8",
      ),
    ) as { file: string; page: number; anchors: string[] }[];
    const audit = [];
    for (const ref of anchors) {
      const document = await book(page, ref.file);
      await ready(page, document.id);
      const checked = await inspect(page, document.id, ref.page, ref.page);
      const text = checked.paragraphs
        .map((p) => p.text)
        .join(" ")
        .toLowerCase();
      const positions = ref.anchors.map((anchor) =>
        text.indexOf(anchor.toLowerCase()),
      );
      const adjacent = positions
        .slice(1)
        .map(
          (value, index) => positions[index]! >= 0 && value > positions[index]!,
        );
      audit.push({
        file: ref.file,
        page: ref.page,
        anchors: ref.anchors,
        positions,
        adjacent,
        contentTypes: [...new Set(checked.paragraphs.map((p) => p.kind))],
        findings: checked.paragraphs
          .filter((p) =>
            ref.file === "acl-2024.pdf"
              ? /UNIG EN\b/i.test(p.text)
              : /(?:slope of the line is|=\s*-\s*3|^5\b)/.test(p.text),
          )
          .map((p) => ({ type: p.kind, text: p.text.slice(0, 120) })),
      });
    }
    await writeFile(
      join(output, "reference-audit.json"),
      JSON.stringify(audit, null, 2),
    );

    await openDebug(page, sample.id);
    const systemDpi = await dpi(app.pid);
    const firstRatio = await page.evaluate(() => window.devicePixelRatio);
    if (expectedDpi) {
      expect(systemDpi).toBe(expectedDpi);
      expect(firstRatio).toBeCloseTo(expectedDpi / 96, 2);
    }
    measurement.nativeDpi = {
      windowDpi: systemDpi,
      devicePixelRatio: firstRatio,
    };
    const latency = [];
    const approaches = indexed.filter((word) => word.text === "approach");
    const target = await analysis<PageIndex>(page, "target", {
      id: sample.id,
      target: approaches[0]!.id,
    });
    const context = resolveIndexedText(target, approaches[0]!.id);
    expect(context?.paragraph.id).toBe(approaches[0]!.paragraph.id);
    expect(context?.sentence?.text).toBe(truth.sentences[2]);
    expect(context?.previous?.text).toBe(truth.sentences[1]);
    expect(context?.next?.text).toBe(truth.sentences[3]);
    const firstId = await clickWord(
      page,
      "An approach improves",
      "approach",
      "approach",
      false,
      approaches[0]!.id,
    );
    expect(
      await clickWord(
        page,
        "An approach improves",
        "approach",
        "approach",
        true,
        approaches[1]!.id,
      ),
    ).not.toBe(firstId);
    await clickWord(
      page,
      "Our infor-",
      "infor",
      "information",
      false,
      information.id,
    );
    const inforId = await page
      .locator("[data-analysis-id]")
      .getAttribute("data-analysis-id");
    expect(
      await clickWord(page, "mation retrieval", "mation", "information"),
    ).toBe(inforId);
    await page.screenshot({ path: join(output, "words.png") });
    const point = await position(page, "Dr. Reed", "Reed");
    await page.mouse.dblclick(point.x, point.y);
    await expect(page.locator("[data-analysis-hit=sentence]")).toHaveText(
      truth.sentences[0]!,
    );
    await delay(320);
    await expect(page.locator("[data-analysis-hit=sentence]")).toHaveText(
      truth.sentences[0]!,
    );
    await page.getByRole("button", { name: "句子", exact: true }).click();
    await page.screenshot({ path: join(output, "sentences.png") });
    await page.getByRole("button", { name: "段落", exact: true }).click();
    await page.screenshot({ path: join(output, "paragraphs.png") });
    await page
      .getByRole("textbox", { name: "索引 ID", exact: true })
      .fill(cross.sentences[0]!.id);
    await page.getByRole("button", { name: "定位", exact: true }).click();
    await expect(page.getByRole("spinbutton", { name: "页码" })).toHaveValue(
      "2",
    );
    await page.getByRole("spinbutton", { name: "页码" }).fill("1");
    await page.getByRole("spinbutton", { name: "页码" }).press("Enter");
    await page
      .getByRole("combobox", { name: "阅读模式" })
      .selectOption("single");
    const geometry = [];
    for (const percent of [75, 100, 150, 200]) {
      const zoom = page.getByRole("spinbutton", { name: "缩放百分比" });
      await zoom.fill(String(percent));
      await zoom.press("Enter");
      for (let rotation = 0; rotation < 4; rotation++) {
        let used = "";
        for (const [anchor, word] of [
          ["Dr. Reed", "Reed"],
          ["Precision weights", "WWW"],
          ["Second section", "section"],
        ] as const) {
          if (!(await position(page, anchor, word)).onTextLayer) continue;
          await clickWord(page, anchor, word);
          used = word;
          break;
        }
        expect(used, `${percent}%, ${rotation * 90}°`).not.toBe("");
        geometry.push({ percent, rotation: rotation * 90, word: used });
        latency.push(
          Number(
            await page.locator("[data-hit-ms]").getAttribute("data-hit-ms"),
          ),
        );
        await page.getByRole("button", { name: "顺时针旋转" }).click();
      }
    }
    measurement.geometry = geometry;
    const viewport = await page.getByLabel("阅读区域").boundingBox();
    await page.mouse.click(viewport!.x + 25, viewport!.y + 25);
    await expect(page.locator("[data-analysis-hit=none]")).toBeVisible();
    await clickWord(page, "Precision weights", "WWW");
    await clickWord(page, "Precision weights", "iii");
    const gap = await position(page, "Precision weights", " ", true);
    await page.mouse.click(gap.x, gap.y);
    await expect(page.locator("[data-analysis-hit=none]")).toBeVisible();
    const startText = await position(page, "Precision weights", "Precision");
    const endText = await position(page, "Precision weights", "WWW");
    await page.mouse.move(startText.x, startText.y);
    await page.mouse.down();
    await page.mouse.move(endText.x, endText.y, { steps: 12 });
    await page.mouse.up();
    await expect
      .poll(() => page.evaluate(() => getSelection()?.toString()))
      .toContain("weights");
    await page.keyboard.press("Control+c");
    await expect
      .poll(async () =>
        (
          await powershell("(Get-Clipboard -Raw) -like '*weights*'")
        ).stdout.trim(),
      )
      .toBe("True");
    await page.getByRole("button", { name: "搜索全文" }).click();
    await page.getByRole("textbox", { name: "搜索 PDF 文本" }).fill("approach");
    await expect(page.locator(".textLayer .highlight").first()).toBeVisible();
    await page.getByRole("textbox", { name: "搜索 PDF 文本" }).fill("");
    await page.getByRole("spinbutton", { name: "页码" }).fill("4");
    await page.getByRole("spinbutton", { name: "页码" }).press("Enter");
    await expect(
      page.locator('.page[data-page-number="4"] canvas[role="presentation"]'),
    ).toBeVisible();
    await expect(
      page.locator('.page[data-page-number="1"] .textLayer'),
    ).toHaveCount(0);
    await page.getByRole("spinbutton", { name: "页码" }).fill("1");
    await page.getByRole("spinbutton", { name: "页码" }).press("Enter");
    await clickWord(page, "Dr. Reed", "Reed");

    await close(app);
    app = await start(expectedDpi ? undefined : 1.5);
    page = app.page;
    await ready(page, sample.id);
    const restored = await inspect(page, sample.id, 1, 4);
    expect(restored.paragraphs.map((p) => p.id)).toEqual(
      raw.paragraphs.map((p) => p.id),
    );
    await openDebug(page, sample.id);
    await clickWord(page, "Dr. Reed", "Reed");
    measurement.dpi = [
      { windowDpi: systemDpi, devicePixelRatio: firstRatio },
      {
        windowDpi: await dpi(app.pid),
        devicePixelRatio: await page.evaluate(() => window.devicePixelRatio),
      },
    ];
    expect(
      (measurement.dpi as { devicePixelRatio: number }[])[1]!.devicePixelRatio,
    ).toBeCloseTo(expectedDpi ? expectedDpi / 96 : 1.5, 2);
    const zoom = page.getByRole("spinbutton", { name: "缩放百分比" });
    await zoom.fill("75");
    await zoom.press("Enter");
    await page.getByRole("button", { name: "顺时针旋转" }).click();
    await clickWord(page, "Dr. Reed", "Reed");
    latency.push(
      Number(await page.locator("[data-hit-ms]").getAttribute("data-hit-ms")),
    );
    measurement.hitMs = latency;
    await page.getByRole("link", { name: "返回书架" }).click();
    await expect(
      page.getByRole("heading", { name: "本地书架", exact: true }),
    ).toBeVisible();

    const initialSize = (await stat(db)).size;
    const initialAllocation = await allocatedBytes(db);
    const values: number[] = [];
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        values.push(await memory(app.pid));
        await delay(150);
      }
    })();
    let big: TestBook;
    let stats: AnalysisStats;
    try {
      const importStarted = performance.now();
      await pick(app, [large]);
      big = await book(page, "large-360.pdf");
      const listed = performance.now();
      measurement.importToShelfMs = listed - importStarted;
      await expect
        .poll(
          async () => {
            const job = await state(page, big.id);
            measurement.progressBeforeInput = job;
            return job?.status;
          },
          { intervals: [20, 40, 100] },
        )
        .toMatch(/^(extracting|indexing)$/);
      const forward = performance.now();
      const input = page.getByRole("textbox", { name: "搜索书名" });
      await input.fill("Large Reading Collection");
      await expect(input).toHaveValue("Large Reading Collection");
      measurement.inputRoundTripMs = performance.now() - forward;
      measurement.progressDuringInput = await state(page, big.id);
      expect(
        (measurement.progressDuringInput as AnalysisStats).status,
      ).not.toBe("ready");
      await input.fill("");
      stats = await ready(page, big.id);
      measurement.shelfToReadyMs = performance.now() - listed;
    } finally {
      sampling = false;
      await sampler;
    }
    const cache = [];
    for (const target of [1, 30, 120, 220, 300, 360]) {
      const now = performance.now();
      await analysis<PageIndex>(page, "page", { id: big!.id, page: target });
      cache.push(performance.now() - now);
    }
    const payloadBytes = await database<number>(
      db,
      `q=db.execute("SELECT coalesce(sum(length(cast(raw AS blob))+length(cast(evidence AS blob))),0) FROM analysis_pages WHERE document_id=${big!.id}").fetchone()[0]; r=db.execute("SELECT coalesce(sum(length(cast(data AS blob))),0) FROM analysis_paragraphs WHERE document_id=${big!.id}").fetchone()[0]; print(q+r)`,
    );
    Object.assign(measurement, {
      benchmark: stats!,
      databaseGrowthBytes: (await stat(db)).size - initialSize,
      databaseAllocatedGrowthBytes:
        (await allocatedBytes(db)) - initialAllocation,
      payloadBytes,
      workingSetSamples: values,
      cacheMs: cache,
    });

    await invoke(page, "delete_document", { id: big!.id });
    await page.reload();
    await pick(app, [large]);
    const interrupted = await book(page, "large-360.pdf");
    let checkpoint = 0;
    await expect
      .poll(
        async () => {
          checkpoint = (await state(page, interrupted.id))?.extracted ?? 0;
          return checkpoint;
        },
        { timeout: 10000, intervals: [25, 50, 75] },
      )
      .toBeGreaterThan(0);
    expect(checkpoint).toBeLessThan(360);
    await close(app);
    const saved = await database<[number, number]>(
      db,
      `print(json.dumps(db.execute("SELECT j.extracted,(SELECT count(*) FROM analysis_pages WHERE document_id=${interrupted.id}) FROM analysis_jobs j WHERE j.document_id=${interrupted.id}").fetchone()))`,
    );
    expect(saved[0]).toBe(saved[1]);
    expect(saved[0]).toBeLessThan(360);
    app = await start(expectedDpi ? undefined : 1.5);
    page = app.page;
    await ready(page, interrupted.id);
    const resumed = await database<number>(
      db,
      `print(db.execute("SELECT count(*) FROM analysis_pages WHERE document_id=${interrupted.id}").fetchone()[0])`,
    );
    expect(resumed).toBe(360);
    measurement.resume = { saved: saved[0], finalRows: resumed };
    await openDebug(page, sample.id);
    const exported = join(output, "structured.json");
    await unlink(exported).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    await pick(app, [exported], "导出 JSON");
    await expect
      .poll(async () => {
        try {
          return (await stat(exported)).size > 0;
        } catch {
          return false;
        }
      })
      .toBe(true);
    expect(JSON.parse(await readFile(exported, "utf8")).parserVersion).toBe(2);

    await page.getByRole("link", { name: "返回书架" }).click();
    await clean(page, db, files);
    expect(
      await database<number>(
        db,
        "print(int(db.execute('PRAGMA foreign_key_check').fetchone() is not None))",
      ),
    ).toBe(0);
  } finally {
    await writeFile(
      join(output, "performance.json"),
      JSON.stringify(measurement, null, 2),
    );
    await close(app).catch(async (error: unknown) => {
      if (await alive(app.pid)) process.kill(app.pid);
      console.warn("Desktop test cleanup", error);
    });
  }
});
