import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium, expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { AnalysisStats } from "../../src/features/analysis/types";
import type { Lookup } from "../../src/features/dictionary/service";

const exec = promisify(execFile);
const out = resolve("test-results/phase-3");
const program = resolve(
  process.env.ENGLISHREADER_TEST_EXE ??
    "src-tauri/target/release/englishreader.exe",
);
const address = "http://127.0.0.1:9225";
const ps = (code: string) =>
  exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", code]);

async function invoke<T>(
  page: Page,
  name: string,
  args: Record<string, unknown> = {},
) {
  return page.evaluate(
    async ([name, args]) => {
      const tauri = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke(
              name: string,
              args: Record<string, unknown>,
            ): Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const answer = await tauri.invoke(name, args);
      return answer instanceof ArrayBuffer
        ? Array.from(new Uint8Array(answer))
        : answer;
    },
    [name, args] as const,
  ) as Promise<T>;
}

async function point(page: Page, anchor: string, word: string, last = false) {
  const span = page
    .locator('.pdfViewer .textLayer span[role="presentation"]')
    .filter({ hasText: anchor })
    .first();
  await span.scrollIntoViewIfNeeded();
  await span.evaluate((node) =>
    node.scrollIntoView({ block: "center", inline: "center" }),
  );
  return span.evaluate(
    (node, { word, last }) => {
      const content = node.textContent!;
      const start = last ? content.lastIndexOf(word) : content.indexOf(word);
      if (start < 0)
        throw new Error("Fixture word is missing from the text layer: " + word);
      const range = document.createRange();
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let offset = 0;
      const end = start + word.length;
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const length = text.textContent!.length;
        if (offset <= start && start < offset + length)
          range.setStart(text, start - offset);
        if (offset < end && end <= offset + length) {
          range.setEnd(text, end - offset);
          break;
        }
        offset += length;
      }
      const rect = range.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    },
    { word, last },
  );
}

function definition(page: Page) {
  return page.getByRole("dialog", { name: "单词释义" });
}

async function wordAt(
  page: Page,
  anchor: string,
  word: string,
  expected = word,
  last = false,
) {
  const location = await point(page, anchor, word, last);
  await page.mouse.click(location.x, location.y);
  const card = definition(page);
  await expect(card).toHaveAttribute("data-open-ms", /.+/);
  await expect(
    card.getByRole("heading", { name: expected, exact: true }).first(),
  ).toBeVisible();
  const bounds = (await card.boundingBox())!;
  const window = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
  }));
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(window.width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(window.height);
  expect(
    location.x < bounds.x ||
      location.x > bounds.x + bounds.width ||
      location.y < bounds.y ||
      location.y > bounds.y + bounds.height,
  ).toBe(true);
  return {
    location,
    id: await card.getAttribute("data-occurrence"),
    visibleMs: Number(await card.getAttribute("data-open-ms")),
    arbitrationMs: Number(await card.getAttribute("data-arbitration-ms")),
    queryMs: Number(await card.getAttribute("data-query-ms")),
    coldMs: await card.getAttribute("data-dictionary-open-ms"),
  };
}

function capture(accent: string) {
  const child = spawn(
    "python",
    [resolve("tests/dictionary/loopback.py"), join(out, accent + ".wav")],
    {
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONPATH: resolve(".tmp/stage3/audio-test-tools"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stderr = "";
  let stdout = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const completed = new Promise<{
    device: string;
    peak: number;
    rms: number;
    frames: number;
    sha256: string;
  }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code) reject(new Error(stderr));
      else resolve(JSON.parse(stdout.trim().split(/\r?\n/).at(-1)!));
    });
  });
  void completed.catch(() => {});
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.startsWith("ready")) resolve();
    });
    void completed.catch(reject);
  });
  return { ready, completed };
}

test("offline dictionary in a real Windows PDF reader with actual WASAPI playback", async () => {
  await mkdir(out, { recursive: true });
  const child = spawn(program, [], {
    stdio: "ignore",
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        '--remote-debugging-port=9225 --remote-debugging-address=127.0.0.1 --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE tauri.localhost, EXCLUDE ipc.localhost"',
    },
  });
  const metrics: Record<string, unknown> = {};
  let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
  let page: Page | undefined;
  const fixtureIds: number[] = [];
  try {
    await expect
      .poll(
        async () => {
          try {
            const targets = (await (
              await fetch(address + "/json/list")
            ).json()) as { url: string }[];
            return targets.some(({ url }) => /tauri\.localhost/.test(url));
          } catch {
            return false;
          }
        },
        { timeout: 20000 },
      )
      .toBe(true);
    browser = await chromium.connectOverCDP(address, { noDefaults: true });
    const context = browser.contexts()[0]!;
    await context.route(
      /^https?:\/\/(?!tauri\.localhost\/|ipc\.localhost\/)/,
      (route) => route.abort(),
    );
    page = context.pages()[0]!;
    const app = page;
    await expect(
      app.getByRole("heading", { name: "本地书架", exact: true }),
    ).toBeVisible();
    expect(
      Number(
        (await ps("(Get-Process -Id " + child.pid + ").MainWindowHandle"))
          .stdout,
      ),
    ).toBeGreaterThan(0);
    const dpi = await ps(
      "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class ProbeDpi { [DllImport(\"user32\")] public static extern uint GetDpiForWindow(IntPtr p); }'; [ProbeDpi]::GetDpiForWindow((Get-Process -Id " +
        child.pid +
        ").MainWindowHandle)",
    );
    metrics.nativeDpi = Number(dpi.stdout.trim());
    metrics.ratio = await app.evaluate(() => devicePixelRatio);
    const expected = Number(process.env.ENGLISHREADER_EXPECT_WINDOW_DPI);
    if (expected) {
      expect(metrics.nativeDpi).toBe(expected);
      expect(metrics.ratio).toBe(expected / 96);
    }
    const doubleClick = await invoke<number>(app, "word_double_click_ms");
    metrics.doubleClickMs = doubleClick;
    const files = [
      ".tmp/pdf-stage2/analysis-layout.pdf",
      ".tmp/pdf-stage2/references/acl-2024.pdf",
      ".tmp/stage3/dense-multi-news.pdf",
      ".tmp/pdf-fixtures/学习资料 & notes #1.pdf",
    ].map((file) => resolve(file));
    await app.getByRole("link", { name: "软件设置" }).click();
    const database = join(
      await app.getByRole("definition").nth(2).innerText(),
      "database",
      "englishreader.sqlite3",
    );
    await app.getByRole("link", { name: "本地书架" }).click();
    const raw = await exec("python", [
      "-c",
      "import json, sqlite3, sys; from pathlib import Path; db=sqlite3.connect(Path(sys.argv[1]).as_uri()+'?mode=ro',uri=True); print(json.dumps(db.execute('SELECT id,sha256 FROM documents').fetchall()))",
      database,
    ]);
    const hashes = await Promise.all(
      files.map(async (file) =>
        createHash("sha256")
          .update(await readFile(file))
          .digest("hex"),
      ),
    );
    for (const [id, hash] of JSON.parse(raw.stdout) as [number, string][]) {
      if (hashes.includes(hash)) await invoke(app, "delete_document", { id });
    }
    await app.reload();
    const nativeFiles = join(out, "files.json");
    await writeFile(nativeFiles, JSON.stringify(files));
    const start = performance.now();
    await app.getByRole("button", { name: "导入 PDF", exact: true }).click();
    await exec("powershell.exe", [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      resolve("tests/windows/native-picker.ps1"),
      "-AppProcessId",
      String(child.pid),
      "-FileList",
      nativeFiles,
    ]);
    let books: { id: number; fileName: string }[] = [];
    await expect
      .poll(
        async () => {
          const current = await invoke<typeof books>(app, "list_documents");
          books = files.flatMap((file) =>
            current.filter((book) => book.fileName === basename(file)),
          );
          return books.length;
        },
        { timeout: 15000 },
      )
      .toBe(4);
    fixtureIds.push(...books.map(({ id }) => id));
    const [synthetic, acl, dense, single] = fixtureIds;
    let jobs: AnalysisStats[] = [];
    await expect
      .poll(
        async () => {
          jobs = await invoke<AnalysisStats[]>(app, "parse_analysis", {
            request: { action: "statuses" },
          });
          return jobs.filter(
            (job) => fixtureIds.includes(job.id) && job.status === "ready",
          ).length;
        },
        { timeout: 90000 },
      )
      .toBe(4);
    metrics.allImportedAndIndexedMs = performance.now() - start;
    const large = jobs.find((job) => job.id === dense)!;
    expect(large.characters).toBeGreaterThan(20000);
    metrics.dense = large;
    const open = async (id: number) => {
      await app.locator('a[href="#reader/' + id + '"]').click();
      await app.getByRole("link", { name: "预览原始 PDF" }).click();
      await expect(
        app.locator('.pdfViewer canvas[role="presentation"]').first(),
      ).toBeVisible();
    };
    const back = () => app.getByRole("link", { name: "返回书架" }).click();
    const esc = () => app.keyboard.press("Escape");
    await open(synthetic!);
    const first = await wordAt(app, "An approach improves", "approach");
    expect(first.coldMs).not.toBeNull();
    await expect(
      definition(app).getByText("方法", { exact: false }).first(),
    ).toBeVisible();
    metrics.firstHit = first;
    await esc();
    const next = await wordAt(
      app,
      "An approach improves",
      "approach",
      "approach",
      true,
    );
    expect(next.id).not.toBe(first.id);
    const split = await wordAt(app, "Our infor-", "infor", "information");
    expect(
      (await wordAt(app, "mation retrieval", "mation", "information")).id,
    ).toBe(split.id);
    const underlines = app.locator('[data-mark="word"] path[d]');
    await expect(underlines).toHaveCount(2);
    await expect(underlines.first()).toHaveCSS("stroke-width", "0.95px");
    await expect(underlines.first()).toHaveCSS("stroke-linecap", "round");
    await app.screenshot({ path: join(out, "pdf-definition.png") });
    await esc();
    await expect(underlines).toHaveCount(0);
    await wordAt(app, "Precision weights", "WWW");
    const view = (await app.getByLabel("阅读区域").boundingBox())!;
    await app.mouse.click(view.x + 15, view.y + 15);
    await expect(definition(app)).toHaveCount(0);
    const reed = await point(app, "Dr. Reed", "Reed");
    await app.evaluate(() =>
      document.addEventListener(
        "reader-sentence-hit",
        () => {
          document.body.dataset.sentenceHit = "true";
        },
        { once: true },
      ),
    );
    await app.mouse.dblclick(reed.x, reed.y, {
      delay: Math.max(10, Math.min(doubleClick - 100, 345)),
    });
    await expect(app.locator("body")).toHaveAttribute(
      "data-sentence-hit",
      "true",
    );
    await delay(doubleClick + 20);
    await expect(definition(app)).toHaveCount(0);
    expect(await app.evaluate(() => getSelection()?.toString())).toContain(
      "Reed",
    );
    await app.keyboard.press("Control+c");
    expect(
      (await ps("(Get-Clipboard -Raw) -like '*Reed*'")).stdout.trim(),
    ).toBe("True");
    const dragStart = await point(app, "Precision weights", "Precision");
    const dragEnd = await point(app, "Precision weights", "WWW");
    await app.mouse.move(dragStart.x, dragStart.y);
    await app.mouse.down();
    await app.mouse.move(dragEnd.x, dragEnd.y, { steps: 12 });
    await app.mouse.up();
    expect(await app.evaluate(() => getSelection()?.toString())).toContain(
      "weights",
    );
    await delay(doubleClick + 20);
    await expect(definition(app)).toHaveCount(0);
    await app.getByRole("button", { name: "搜索全文" }).click();
    const search = app.getByRole("textbox", { name: "搜索 PDF 文本" });
    await search.fill("approach");
    await expect(app.locator(".textLayer .highlight").first()).toBeVisible();
    await search.fill("");
    const earlier = await point(app, "An approach improves", "approach");
    const later = await point(app, "mation retrieval", "retrieval");
    await app.mouse.click(earlier.x, earlier.y);
    await delay(70);
    await app.mouse.click(later.x, later.y);
    await expect(
      definition(app)
        .getByRole("heading", { name: "retrieval", exact: true })
        .first(),
    ).toBeVisible();
    await esc();
    await app
      .getByRole("combobox", { name: "阅读模式" })
      .selectOption("single");
    const pageNumber = app.getByRole("spinbutton", { name: "页码" });
    await pageNumber.fill("4");
    await pageNumber.press("Enter");
    await expect(
      app.locator('.page[data-page-number="1"] .textLayer'),
    ).toHaveCount(0);
    await pageNumber.fill("1");
    await pageNumber.press("Enter");
    await wordAt(app, "Dr. Reed", "Reed");
    await esc();
    const geometry = [];
    const zoom = app.getByRole("spinbutton", { name: "缩放百分比" });
    for (const percent of [75, 100, 150, 200]) {
      await zoom.fill(String(percent));
      await zoom.press("Enter");
      for (const rotation of [0, 90, 180, 270]) {
        geometry.push({
          percent,
          rotation,
          ...(await wordAt(app, "An approach improves", "approach")),
        });
        await esc();
        await app.getByRole("button", { name: "顺时针旋转" }).click();
      }
    }
    metrics.geometry = geometry;
    const pending = await point(app, "An approach improves", "approach");
    await app.mouse.click(pending.x, pending.y);
    await back();
    await open(acl!);
    await expect(definition(app)).toHaveCount(0);
    const left = await wordAt(
      app,
      "Although pre-trained",
      "Although",
      "although",
    );
    await esc();
    const right = await wordAt(app, "Meanwhile", "Meanwhile", "meanwhile");
    expect(right.location.x).toBeGreaterThan(left.location.x + 50);
    await app.screenshot({ path: join(out, "two-column-definition.png") });
    await back();
    await open(single!);
    await wordAt(app, "Quartz language practice", "Quartz", "quartz");
    await back();
    await open(dense!);
    await wordAt(app, "quality of the dataset", "dataset");
    await esc();
    await app.getByRole("button", { name: "查词典", exact: true }).click();
    const manual = app.getByRole("dialog", { name: "查词典" });
    const input = manual.getByRole("textbox", { name: "词典搜索" });
    const lookup = async (value: string) => {
      await input.fill(value);
      await input.press("Enter");
      await expect(manual).toHaveAttribute("data-open-ms", /.+/);
    };
    await lookup("STUDIES");
    await expect(
      manual.getByRole("heading", { name: "study", exact: true }),
    ).toBeVisible();
    await expect(
      manual.getByRole("heading", { name: /^studies$/i }),
    ).toHaveCount(0);
    await expect(manual.locator(".definition-entry")).toHaveCount(1);
    await expect(manual.getByText("词形", { exact: true })).toHaveCount(0);
    await lookup("happy");
    await expect(
      manual.getByRole("heading", { name: "adj.", exact: true }),
    ).toBeVisible();
    await lookup("saw");
    for (const lemma of ["saw", "see"])
      await expect(
        manual.getByRole("heading", { name: lemma, exact: true }),
      ).toBeVisible();
    await lookup("zzzunattestedqlmnop");
    await expect(manual.getByText("本地词典未收录这个词。")).toBeVisible();
    await lookup("water");
    const water = (label: string) =>
      manual.getByRole("button", { name: label + "发音 water", exact: true });
    const output = [];
    for (const [accent, label] of [
      ["gb", "英式"],
      ["us", "美式"],
    ] as const) {
      const tap = capture(accent);
      await tap.ready;
      await water(label).click();
      const active = manual.locator(
        '[data-voice="' + accent + '"][data-audio-ms]',
      );
      await expect(active).toBeVisible();
      const startupMs = Number(await active.getAttribute("data-audio-ms"));
      const recorded = await tap.completed;
      expect(recorded.rms).toBeGreaterThan(0.00002);
      const wave = Buffer.from(
        await invoke<number[]>(app, "pronounce_word", {
          word: "water",
          voice: accent,
        }),
      );
      expect(wave.subarray(0, 4).toString()).toBe("RIFF");
      output.push({
        accent,
        startupMs,
        ...recorded,
        voiceWaveSha: createHash("sha256").update(wave).digest("hex"),
      });
    }
    expect(output[0]!.voiceWaveSha).not.toBe(output[1]!.voiceWaveSha);
    metrics.audio = output;
    await water("英式").click();
    await water("美式").click();
    const stop = manual.locator('[data-voice="us"][data-audio-ms]');
    await expect(stop).toBeVisible();
    await stop.click();
    await expect(manual.locator("[data-voice]")).toHaveCount(0);
    const voiceFile = join(
      dirname(program),
      "offline",
      "speech",
      "espeak-ng-data",
      "lang",
      "gmw",
      "en-US",
    );
    await rename(voiceFile, voiceFile + ".test");
    try {
      await lookup("bank");
      await manual
        .getByRole("button", { name: "美式发音 bank", exact: true })
        .click();
      await expect(manual.getByRole("alert")).toContainText("语音资源无法播放");
    } finally {
      await rename(voiceFile + ".test", voiceFile);
    }
    await lookup("bank");
    await expect(
      manual.getByRole("heading", { name: "n.", exact: true }).first(),
    ).toBeVisible();
    await expect(
      manual.getByRole("heading", { name: "v.", exact: true }).first(),
    ).toBeVisible();
    await manual
      .getByText("银行", { exact: false })
      .first()
      .evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      });
    await app.keyboard.press("Control+c");
    await expect
      .poll(async () =>
        (await ps("(Get-Clipboard -Raw) -like '*银行*'")).stdout.trim(),
      )
      .toBe("True");
    await app.screenshot({ path: join(out, "manual-dictionary.png") });
    const truth = JSON.parse(
      await readFile(resolve("tests/fixtures/dictionary-samples.json"), "utf8"),
    ) as { common: string[]; academic: string[] };
    const ipc = [];
    const backend = [];
    for (const word of [...truth.common, ...truth.academic]) {
      const start = performance.now();
      const result = await invoke<Lookup>(app, "lookup_word", { text: word });
      ipc.push(performance.now() - start);
      backend.push(result.queryMs);
    }
    metrics.ipcQueryMs = ipc;
    metrics.backendQueryMs = backend;
    const memory = await ps(
      "$all=@(Get-CimInstance Win32_Process); $ids=@(" +
        child.pid +
        "); do {$n=$ids.Count; $ids=@($ids+@($all | Where-Object ParentProcessId -in $ids | ForEach-Object ProcessId) | Sort-Object -Unique)} while($ids.Count -gt $n); (Get-Process -Id $ids -ErrorAction SilentlyContinue | Measure-Object -Sum WorkingSet64).Sum",
    );
    metrics.lookupWorkingSetBytes = Number(memory.stdout.trim());
  } finally {
    await writeFile(
      join(out, "performance.json"),
      JSON.stringify(metrics, null, 2),
    );
    if (page && !page.isClosed()) {
      for (const id of fixtureIds)
        await invoke(page, "delete_document", { id }).catch(() => {});
    }
    await browser?.close().catch(() => {});
    if (child.exitCode === null) {
      await ps(
        "$p=Get-Process -Id " +
          child.pid +
          " -ErrorAction SilentlyContinue; if($p) {[void]$p.CloseMainWindow()}",
      ).catch(() => {});
      await expect
        .poll(() => child.exitCode, { timeout: 8000 })
        .not.toBeNull()
        .catch(() => child.kill());
    }
  }
});
