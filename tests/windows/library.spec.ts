import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium, expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";

const powershell = promisify(execFile);
const fixtureRoot = resolve(
  process.env.ENGLISHREADER_FIXTURES ?? ".tmp/pdf-fixtures",
);
const executable = resolve(
  process.env.ENGLISHREADER_EXE ?? "src-tauri/target/release/englishreader.exe",
);
const endpoint = "http://127.0.0.1:9223";
const photoOutput = resolve("test-results/phase-1");
const titles = [
  "English Field Notes",
  "Parallel Reading Study",
  "Figures and Formulas",
  "Scanned Study Sheet",
  "Large Reading Collection",
];

async function windows(command: string) {
  return powershell("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    command,
  ]);
}

async function start() {
  const child = spawn(executable, [], {
    stdio: "ignore",
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-port=9223 --remote-debugging-address=127.0.0.1 " +
        '--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE tauri.localhost, EXCLUDE ipc.localhost"',
    },
  });
  await expect
    .poll(
      async () => {
        try {
          return (await fetch(endpoint + "/json/list")).ok;
        } catch {
          return false;
        }
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  const browser = await chromium.connectOverCDP(endpoint, { noDefaults: true });
  const context = browser.contexts()[0]!;
  const page = context.pages()[0] ?? (await context.waitForEvent("page"));
  await expect(
    page.getByRole("heading", { name: "本地书架", exact: true }),
  ).toBeVisible();
  expect(page.url()).toMatch(/^https?:\/\/tauri\.localhost\//);
  const { stdout } = await windows(
    `(Get-Process -Id ${child.pid}).MainWindowHandle`,
  );
  expect(Number(stdout.trim())).toBeGreaterThan(0);
  await context.route(
    /^https?:\/\/(?!tauri\.localhost\/|ipc\.localhost\/)/,
    (route) => route.abort(),
  );
  return { child, browser, page };
}

async function close(app: { child: ChildProcess; browser: Browser }) {
  await app.browser.close().catch(() => {});
  if (app.child.exitCode === null) {
    await windows(
      `$appProcess = Get-Process -Id ${app.child.pid} -ErrorAction SilentlyContinue; if ($appProcess) { [void]$appProcess.CloseMainWindow() }`,
    );
    await expect
      .poll(() => app.child.exitCode, { timeout: 12_000 })
      .not.toBeNull();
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
      { timeout: 12_000 },
    )
    .toBe(false);
}

function book(page: Page, name: string) {
  return page.getByRole("link", { name: new RegExp(`^${name}`) });
}

async function back(page: Page) {
  await page.getByRole("link", { name: "返回书架" }).click();
  await expect(
    page.getByRole("heading", { name: "本地书架", exact: true }),
  ).toBeVisible();
}

async function removeBook(page: Page, title: string) {
  const item = page.getByRole("button", { name: `删除 ${title}`, exact: true });
  await item.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "删除文档" }).click();
  await expect(item).toHaveCount(0);
}

async function chooseFiles(
  app: { child: ChildProcess; page: Page },
  paths: string[],
) {
  const list = join(photoOutput, "selection.json");
  await writeFile(list, JSON.stringify(paths), "utf8");
  await app.page.getByRole("button", { name: "导入 PDF", exact: true }).click();
  await powershell(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      resolve("tests/windows/native-picker.ps1"),
      "-AppProcessId",
      String(app.child.pid),
      "-FileList",
      list,
    ],
    { timeout: 20_000 },
  );
}

async function goTo(page: Page, target: number) {
  const number = page.getByRole("spinbutton", { name: "页码" });
  await number.fill(String(target));
  await number.press("Enter");
  await expect(number).toHaveValue(String(target));
  await expect(
    page.locator(`.page[data-page-number="${target}"] canvas`).first(),
  ).toBeVisible();
}

async function alignedText(page: Page, word: string) {
  const item = page
    .locator(".textLayer span")
    .filter({ hasText: word })
    .first();
  await expect(item).toBeVisible();
  await expect
    .poll(() =>
      item.evaluate((span) => {
        const canvas = span.closest(".page")?.querySelector("canvas");
        if (!canvas) return 0;
        const view = canvas.getBoundingClientRect();
        const rect = span.getBoundingClientRect();
        const scaleX = canvas.width / view.width;
        const scaleY = canvas.height / view.height;
        const x = Math.max(0, Math.floor((rect.left - view.left) * scaleX));
        const y = Math.max(0, Math.floor((rect.top - view.top) * scaleY));
        const width = Math.floor(
          Math.min(canvas.width - x, rect.width * scaleX),
        );
        const height = Math.floor(
          Math.min(canvas.height - y, rect.height * scaleY),
        );
        if (width < 1 || height < 1) return 0;
        const rgba = canvas
          .getContext("2d")!
          .getImageData(x, y, width, height).data;
        let count = 0;
        for (let index = 0; index < rgba.length; index += 4) {
          if (
            rgba[index + 3]! > 180 &&
            rgba[index]! < 90 &&
            rgba[index + 1]! < 110
          )
            count++;
        }
        return count;
      }),
    )
    .toBeGreaterThan(30);
}

async function workingSet(pid: number) {
  const { stdout } = await windows(
    `$all = @(Get-CimInstance Win32_Process); $descendants = @(${pid}); do { $previous = $descendants.Count; $descendants = @($descendants + @($all | Where-Object ParentProcessId -in $descendants | ForEach-Object ProcessId) | Sort-Object -Unique) } while ($descendants.Count -gt $previous); (Get-Process -Id $descendants -ErrorAction SilentlyContinue | Measure-Object -Sum WorkingSet64).Sum`,
  );
  return Number(stdout.trim());
}

async function removePreviousFixtures(
  page: Page,
  dataRoot: string,
  files: string[],
) {
  const hashes = new Set(
    await Promise.all(
      files.map(async (file) =>
        createHash("sha256")
          .update(await readFile(file))
          .digest("hex"),
      ),
    ),
  );
  const { stdout } = await powershell("python", [
    "-c",
    "import json, pathlib, sqlite3, sys; db = sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri() + '?mode=ro', uri=True); print(json.dumps(db.execute('SELECT sha256, title FROM documents').fetchall()))",
    join(dataRoot, "database", "englishreader.sqlite3"),
  ]);
  const records = JSON.parse(stdout) as [string, string][];
  for (const [hash, title] of records)
    if (hashes.has(hash)) await removeBook(page, title);
}

test("native PDF library, reader, persistence, offline assets and 360-page performance", async () => {
  await mkdir(photoOutput, { recursive: true });
  const originals = [
    "学习资料 & notes #1.pdf",
    "two-column.pdf",
    "figures.pdf",
    "scan.pdf",
    "large-360.pdf",
    "password.pdf",
    "damaged.pdf",
    "not-pdf.pdf",
  ];
  const input = join(photoOutput, "input");
  await mkdir(input, { recursive: true });
  for (const name of originals)
    await copyFile(join(fixtureRoot, name), join(input, name));
  let app = await start();
  try {
    let { page } = app;
    await page.getByRole("link", { name: "软件设置" }).click();
    const dataRoot = await page.getByRole("definition").nth(2).innerText();
    const managed = join(dataRoot, "documents");
    await page.getByRole("link", { name: "本地书架" }).click();
    await removePreviousFixtures(
      page,
      dataRoot,
      originals.slice(0, 5).map((name) => join(input, name)),
    );

    await page.bringToFront();
    await powershell(
      "powershell.exe",
      [
        "-NoProfile",
        "-Sta",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        resolve("tests/windows/native-drop.ps1"),
        "-AppProcessId",
        String(app.child.pid),
        "-DocumentPath",
        join(input, originals[1]!),
      ],
      { timeout: 15_000, windowsHide: true },
    ).catch(
      (
        error: Error & { killed?: boolean; stdout?: string; stderr?: string },
      ) => {
        throw new Error(
          [
            error.message,
            error.killed && "The Windows OLE drag helper timed out",
            error.stdout,
            error.stderr,
          ]
            .filter(Boolean)
            .join("\n"),
          { cause: error },
        );
      },
    );
    await expect(book(page, titles[1]!)).toBeVisible();

    const largePath = join(input, originals[4]!);
    const largeImport = performance.now();
    await chooseFiles(app, [largePath]);
    await expect(book(page, titles[4]!)).toBeVisible({ timeout: 30_000 });
    const importMs = performance.now() - largeImport;
    const firstPage = performance.now();
    await book(page, titles[4]!).click();
    await page.getByRole("link", { name: "预览原始 PDF" }).click();
    await expect(
      page.locator('.page[data-page-number="1"] canvas').first(),
    ).toBeVisible({ timeout: 30_000 });
    await alignedText(page, "Large Reading Collection - 1");
    const firstPageMs = performance.now() - firstPage;
    const cdp = await page.context().newCDPSession(page);
    const memory: {
      checkpoint: string;
      heap: number;
      workingSet: number;
      canvases: number;
    }[] = [];
    async function sample(checkpoint: string) {
      await cdp.send("HeapProfiler.collectGarbage");
      const { usedSize } = await cdp.send("Runtime.getHeapUsage");
      memory.push({
        checkpoint,
        heap: usedSize,
        workingSet: await workingSet(app.child.pid!),
        canvases: await page.locator(".pdfViewer .page canvas").count(),
      });
    }
    await sample("首屏");
    for (let pass = 1; pass <= 5; pass++) {
      for (const target of [25, 90, 160, 240, 315, 360, 150, 1]) {
        await goTo(page, target);
        const viewport = page.getByRole("region", { name: "PDF 页面" });
        await viewport.hover({ position: { x: 220, y: 320 } });
        await page.mouse.wheel(0, 220);
      }
      await sample(`第 ${pass} 轮`);
    }
    expect(
      Math.max(...memory.map((value) => value.canvases)),
    ).toBeLessThanOrEqual(18);
    expect(memory.at(-1)!.heap - memory[1]!.heap).toBeLessThan(
      32 * 1024 * 1024,
    );
    expect(memory.at(-1)!.workingSet - memory[1]!.workingSet).toBeLessThan(
      160 * 1024 * 1024,
    );
    await back(page);
    await expect(page.locator(".pdfViewer canvas")).toHaveCount(0);
    await sample("返回书架");
    await cdp.detach();
    await writeFile(
      join(photoOutput, "performance.json"),
      JSON.stringify(
        {
          pages: 360,
          bytes: (await stat(largePath)).size,
          importMs,
          firstPageMs,
          memory,
        },
        null,
        2,
      ),
    );
    await chooseFiles(
      app,
      originals
        .filter((name) => name !== originals[4] && name !== originals[1])
        .map((name) => join(input, name)),
    );
    await expect(
      page.getByText("已导入 3 份，重复 0 份，失败 3 份。", { exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/此 PDF 需要密码/)).toBeVisible();
    await expect(page.locator(".library-errors li")).toHaveCount(3);
    for (const title of titles) await expect(book(page, title)).toBeVisible();
    const source = join(input, originals[0]!);
    const hash = createHash("sha256")
      .update(await readFile(source))
      .digest("hex");
    expect((await stat(join(managed, hash + ".pdf"))).size).toBe(
      (await stat(source)).size,
    );
    const copies = (await readdir(managed)).filter((entry) =>
      entry.endsWith(".pdf"),
    ).length;
    await chooseFiles(app, [source]);
    await expect(
      page.getByText("已导入 0 份，重复 1 份，失败 0 份。", { exact: true }),
    ).toBeVisible();
    expect(
      (await readdir(managed)).filter((entry) => entry.endsWith(".pdf")),
    ).toHaveLength(copies);
    await page.getByRole("button", { name: "列表视图" }).click();
    await expect(page.locator(".books-list .book-card")).not.toHaveCount(0);
    await page
      .getByRole("combobox", { name: "书架排序" })
      .selectOption("title");
    await expect(page.locator(".book-details h2").first()).toHaveText(
      "English Field Notes",
    );
    await page.getByRole("textbox", { name: "搜索书名" }).fill("Figures");
    await expect(page.locator(".book-card")).toHaveCount(1);
    await page.getByRole("textbox", { name: "搜索书名" }).fill("");
    await page.getByRole("button", { name: "网格视图" }).click();
    await expect(
      page.locator(".books-grid .pdf-thumbnail img").first(),
    ).toBeVisible();
    const importButton = page.getByRole("button", {
      name: "导入 PDF",
      exact: true,
    });
    await expect(importButton).toHaveCSS("color", "rgb(255, 255, 255)");
    await page.screenshot({ path: join(photoOutput, "bookshelf.png") });

    await page
      .getByRole("button", { name: "重命名 English Field Notes" })
      .click();
    await page
      .getByRole("textbox", { name: "书名", exact: true })
      .fill("Renamed Field Notes");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(book(page, "Renamed Field Notes")).toBeVisible();
    await unlink(source);
    await book(page, "Renamed Field Notes").click();
    await page.getByRole("link", { name: "预览原始 PDF" }).click();
    await alignedText(page, "English Field Notes");
    const text = page
      .locator(".textLayer span")
      .filter({ hasText: "Quartz language practice" })
      .first();
    await text.evaluate((span) => {
      const range = window.document.createRange();
      range.selectNodeContents(span);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
    await page.keyboard.press("Control+c");
    await expect
      .poll(async () =>
        (
          await windows(
            "(Get-Clipboard -Raw) -like '*Quartz language practice*'",
          )
        ).stdout.trim(),
      )
      .toBe("True");
    await page.getByRole("button", { name: "Section 3" }).click();
    await expect(page.getByRole("spinbutton", { name: "页码" })).toHaveValue(
      "3",
    );
    await page.getByRole("button", { name: "搜索全文" }).click();
    await page.getByRole("textbox", { name: "搜索 PDF 文本" }).fill("Quartz");
    await expect(page.getByText(/\/ 4 处匹配/)).toBeVisible();
    const beforeSearch = await page
      .getByRole("spinbutton", { name: "页码" })
      .inputValue();
    await page.getByRole("button", { name: "下一处" }).click();
    await expect(
      page.getByRole("spinbutton", { name: "页码" }),
    ).not.toHaveValue(beforeSearch);
    await expect(
      page.locator(".textLayer .highlight.selected").first(),
    ).toBeVisible();
    await page.getByRole("button", { name: "上一处" }).click();
    await expect(page.getByRole("spinbutton", { name: "页码" })).toHaveValue(
      beforeSearch,
    );
    await page.getByRole("button", { name: "缩略图" }).click();
    await page.getByRole("button", { name: "跳到第 2 页" }).click();
    await page.getByRole("button", { name: "添加书签", exact: true }).click();
    await goTo(page, 4);
    await page.getByRole("button", { name: "第 2 页", exact: true }).click();
    await expect(page.getByRole("spinbutton", { name: "页码" })).toHaveValue(
      "2",
    );
    await page
      .getByRole("combobox", { name: "阅读模式" })
      .selectOption("single");
    await page
      .getByRole("combobox", { name: "页面适应方式" })
      .selectOption("page-fit");
    await page.getByRole("button", { name: "放大" }).click();
    const zoom = page.getByRole("spinbutton", { name: "缩放百分比" });
    await zoom.fill("140");
    await zoom.press("Enter");
    await page.getByRole("button", { name: "顺时针旋转" }).click();
    await goTo(page, 3);
    await alignedText(page, "English Field Notes");
    const scroller = page.getByLabel("阅读区域");
    await scroller.evaluate((node) => {
      node.scrollTop = 145;
      node.scrollLeft = 80;
    });
    await expect
      .poll(() => scroller.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(80);
    await page.getByRole("button", { name: "专注阅读" }).click();
    await expect(page.getByLabel("阅读导航")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByLabel("阅读导航")).toBeVisible();
    const offset = await scroller.evaluate((node) => ({
      x: node.scrollLeft,
      y: node.scrollTop,
    }));
    await close(app);
    app = await start();
    page = app.page;
    await expect(book(page, "Renamed Field Notes")).toBeVisible();
    await book(page, "Renamed Field Notes").click();
    await page.getByRole("link", { name: "预览原始 PDF" }).click();
    await expect(page.getByRole("spinbutton", { name: "页码" })).toHaveValue(
      "3",
    );
    await expect(
      page.getByRole("spinbutton", { name: "缩放百分比" }),
    ).toHaveValue("140");
    await expect(page.getByRole("combobox", { name: "阅读模式" })).toHaveValue(
      "single",
    );
    await expect
      .poll(async () =>
        Math.abs(
          (await page
            .getByLabel("阅读区域")
            .evaluate((node) => node.scrollTop)) - offset.y,
        ),
      )
      .toBeLessThan(45);
    await page.getByRole("button", { name: "书签", exact: true }).click();
    await page.getByRole("button", { name: "删除书签 第 2 页" }).click();
    await expect(page.getByText("暂无书签。")).toBeVisible();
    await back(page);

    await book(page, "Parallel Reading Study").click();
    await page.getByRole("link", { name: "预览原始 PDF" }).click();
    const left = await page
      .locator(".textLayer span")
      .filter({ hasText: "Left column example 1." })
      .first()
      .boundingBox();
    const right = await page
      .locator(".textLayer span")
      .filter({ hasText: "Right column example 1." })
      .first()
      .boundingBox();
    expect(right!.x - left!.x).toBeGreaterThan(130);
    await expect(
      page
        .locator(".textLayer")
        .getByText("Quartz language practice.", { exact: true }),
    ).toHaveCount(0);
    await page.screenshot({ path: join(photoOutput, "reader.png") });
    await back(page);
    await book(page, "Figures and Formulas").click();
    await page.getByRole("link", { name: "预览原始 PDF" }).click();
    await alignedText(page, "Cell 1, 1");
    await page
      .getByRole("combobox", { name: "页面适应方式" })
      .selectOption("page-fit");
    await expect(page.locator(".pdfViewer canvas").first()).toBeVisible();
    await page.screenshot({ path: join(photoOutput, "figures.png") });
    await back(page);
    await book(page, "Scanned Study Sheet").click();
    await page.getByRole("link", { name: "预览原始 PDF" }).click();
    await expect(page.locator(".pdfViewer canvas").first()).toBeVisible();
    await expect(
      page.getByText("本页无文本层，扫描内容暂不支持查词和翻译。"),
    ).toBeVisible();
    await back(page);
    const inheritedFile = join(input, originals[1]!);
    const sourceBytes = await readFile(inheritedFile);
    await removeBook(page, "Parallel Reading Study");
    expect(await readFile(inheritedFile)).toEqual(sourceBytes);
    for (const title of ["Renamed Field Notes", ...titles.slice(2)])
      await removeBook(page, title);
    await expect
      .poll(async () => {
        try {
          await stat(join(managed, hash + ".pdf"));
          return true;
        } catch {
          return false;
        }
      })
      .toBe(false);
  } finally {
    await close(app);
  }
});
