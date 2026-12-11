import { randomBytes } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { Profile } from "../../src/features/translation/api";
import { startMock } from "./mock";
import {
  ai,
  dbQuery,
  enqueue,
  fixtures,
  importFiles,
  index,
  indexed,
  invoke,
  job,
  launch,
  output,
  ps,
  restore,
  state,
  stop,
} from "./native";

async function uiWord(
  page: Page,
  line: string,
  word: string,
  expected: string,
) {
  const span = page
    .locator(".pdfViewer .textLayer span[role=presentation]")
    .filter({ hasText: line })
    .first();
  await span.scrollIntoViewIfNeeded();
  const pos = await span.evaluate((node, value) => {
    const text = node.firstChild!;
    const start = text.textContent!.indexOf(value);
    if (start < 0) throw new Error("Word absent from PDF span");
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + value.length);
    const rect = range.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }, word);
  const began = performance.now();
  await page.mouse.click(pos.x, pos.y);
  const card = page.getByRole("dialog", { name: "单词释义" });
  await expect(
    card.getByRole("region", { name: "AI 当前语境释义" }),
  ).toContainText(expected);
  return {
    card,
    ms: performance.now() - began,
    occurrence: await card.getAttribute("data-occurrence"),
  };
}

test("发布版使用 Windows 凭据和 Mock 完成翻译、断点恢复及零请求查词", async () => {
  const key = "fixture-" + randomBytes(22).toString("hex");
  const mock = await startMock(key);
  let app = await launch();
  const initial = await ai<{ profile: Profile }>(app.page, "settings");
  const saved = await dbQuery<[[string]]>(
    app.db,
    "SELECT value FROM app_metadata WHERE key='ai_profile'",
  );
  const ids: number[] = [];
  const metrics: Record<string, unknown> = {};
  try {
    let { page } = app;
    const profile: Profile = {
      ...initial.profile,
      baseUrl: mock.baseUrl,
      model: "fixture",
      localHttp: true,
      parallel: 3,
      timeoutSeconds: 1,
      retries: 6,
      contextTokens: 16_384,
      outputTokens: 4096,
      inputPrice: 1,
      outputPrice: 2,
      jsonMode: false,
      jsonSchema: false,
      disableThinking: false,
    };
    await page.getByRole("link", { name: "软件设置" }).click();
    await page.getByLabel("API Base URL").fill(profile.baseUrl);
    await page.getByLabel("API 密钥").fill(key);
    await page.getByLabel("模型名称").fill(profile.model);
    await page.getByText("高级参数", { exact: true }).click();
    await page.getByLabel("允许本机服务使用明文 HTTP").check();
    await page.getByLabel(/请求 JSON 输出/).uncheck();
    await page.getByLabel(/请求 JSON Schema/).uncheck();
    await page.getByLabel(/请求关闭模型思考/).uncheck();
    await page.getByLabel("并发请求数").fill(String(profile.parallel));
    await page
      .getByLabel("请求超时（秒）")
      .fill(String(profile.timeoutSeconds));
    await page.getByLabel("最大重试次数").fill(String(profile.retries));
    await page
      .getByLabel("模型上下文上限（Token）")
      .fill(String(profile.contextTokens));
    await page
      .getByLabel("单次输出上限（Token）")
      .fill(String(profile.outputTokens));
    await page.getByLabel("每百万输入 Token 单价").fill("1");
    await page.getByLabel("每百万输出 Token 单价").fill("2");
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(page.getByText("设置已保存。")).toBeVisible();
    await expect(page.getByLabel("API 密钥")).toHaveValue("");
    await page.getByRole("button", { name: "测试连接" }).click();
    await expect(
      page.getByText("连接正常，已收到模型推理响应。"),
    ).toBeVisible();
    await page.getByText("高级参数", { exact: true }).click();
    await page
      .getByRole("region", { name: "AI 服务" })
      .scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, "ai-settings.png") });
    await expect(
      ai(page, "test", { profile, key: "bad-fixture" }),
    ).rejects.toMatchObject({ code: "ai_auth" });
    for (const [model, code] of [
      ["unknown", "ai_model"],
      ["quota", "ai_quota"],
      ["redirect", "ai_redirect"],
    ]) {
      await expect(
        ai(page, "test", { profile: { ...profile, model }, key: null }),
      ).rejects.toMatchObject({ code });
    }
    expect(mock.stats.leak).toBe(0);
    await expect(
      ai(page, "test", {
        profile: { ...profile, baseUrl: "http://192.0.2.1/v1" },
        key: null,
      }),
    ).rejects.toMatchObject({ code: "ai_config" });
    ids.push(
      ...(await importFiles(app, [
        join(fixtures, "Translation Context Fixture.pdf"),
        join(fixtures, "Translation Queue Fixture.pdf"),
        resolve(".tmp/pdf-fixtures/scan.pdf"),
      ])),
    );
    const [doc, queued, scan] = ids as [number, number, number];
    await indexed(page, doc);
    await indexed(page, queued);
    await indexed(page, scan, "scan");
    await expect(
      ai(page, "estimate", { document: scan }),
    ).rejects.toMatchObject({ code: "ai_scan" });
    await page.locator(`a[href="#reader/${doc}"]`).click();
    await expect(
      page.getByRole("link", { name: "预览原始 PDF" }),
    ).toBeVisible();
    await expect(page.locator(".pdfViewer canvas")).toHaveCount(0);
    await page.getByRole("button", { name: "估算全文翻译" }).click();
    await expect(
      page.getByRole("button", { name: "确认开始翻译" }),
    ).toBeDisabled();
    const guess = await ai<{ profileId: string }>(page, "estimate", {
      document: doc,
    });
    await expect(
      ai(page, "start", {
        request: {
          document: doc,
          profileId: guess.profileId,
          confirmed: false,
          replace: false,
        },
      }),
    ).rejects.toMatchObject({ code: "ai_consent" });

    mock.options.faults.push(
      "duplicates",
      "wrong",
      "fenced",
      "omit",
      "invalid",
      "rate",
      "server",
      "hang",
      "reset",
      "truncated",
      "no_usage",
    );
    mock.options.delayMs = 230;
    await page.getByLabel(/我同意将此 PDF/).check();
    await page.getByRole("button", { name: "确认开始翻译" }).click();
    const jobB = await enqueue(page, queued, 1);
    await state(page, queued, "budget");
    expect((await job(page, queued))?.requests).toBe(0);
    await ai(page, "control", { job: jobB.id, operation: "lift_budget" });
    await expect(
      page.getByRole("progressbar", { name: "翻译总进度" }),
    ).toBeVisible();
    const first = (await job(page, doc))!;
    if (["queued", "running", "retry"].includes(first.state)) {
      await ai(page, "control", { job: first.id, operation: "pause" });
      await state(page, doc, "paused");
      const paused = (await job(page, doc))!.requests;
      await delay(1250);
      expect((await job(page, doc))?.requests).toBe(paused);
      await ai(page, "control", { job: first.id, operation: "resume" });
    }
    const deadline = performance.now();
    const [a, b] = await Promise.all([
      state(page, doc, "complete", 140_000),
      state(page, queued, "complete", 140_000),
    ]);
    expect(a.sentencesDone).toBe(a.scope.sentences);
    expect(a.wordsDone).toBe(a.scope.words);
    expect(a.inputTokens).toBeGreaterThan(0);
    expect(a.failedRequests + b.failedRequests).toBeGreaterThan(0);
    expect(a.unknownUsage + b.unknownUsage).toBeGreaterThan(0);
    expect(mock.stats.injected).toBe(true);
    const peak = await dbQuery<[[number]]>(
      app.db,
      "SELECT max(c) FROM (SELECT (SELECT count(*) FROM translation_batches a WHERE a.requested_at<=b.requested_at AND a.finished_at>b.requested_at) c FROM translation_batches b WHERE b.job_id IN (?,?))",
      [a.id, b.id],
    );
    metrics.faults = mock.stats.requests
      .filter((request) => request.fault)
      .map(({ fault }) => fault);
    metrics.initial = {
      completedAfterMs: performance.now() - deadline,
      mockPeak: mock.stats.max,
      coarseOverlaps: peak[0]?.[0],
      a,
      b,
    };
    expect(mock.stats.requests.some(({ fault }) => fault === "hang")).toBe(
      true,
    );

    // Persist an incomplete job while retaining previously completed work for the same book.
    mock.options.faults = [];
    await ai(page, "save", {
      profile: { ...profile, parallel: 1, timeoutSeconds: 4 },
      key: null,
      delete: false,
    });
    mock.options.delayMs = 850;
    const interrupted = await enqueue(page, queued);
    await expect
      .poll(
        async () => {
          const candidate = await job(page, queued);
          return Boolean(
            candidate &&
            candidate.wordsDone > 0 &&
            candidate.wordsDone < candidate.scope.words,
          );
        },
        { timeout: 15000, intervals: [60, 120, 180] },
      )
      .toBe(true);
    await ai(page, "control", { job: interrupted.id, operation: "pause" });
    await state(page, queued, "paused");
    await expect.poll(async () => (await job(page, queued))?.active).toBe(0);
    const checkpoint = await dbQuery<[number, number][]>(
      app.db,
      "SELECT id,generation FROM translation_units WHERE job_id=? AND state='done' ORDER BY id",
      [interrupted.id],
    );
    expect(checkpoint.length).toBeGreaterThan(0);
    await page.evaluate((id) => {
      location.hash = `translation/${id}`;
    }, queued);
    await expect(page.getByRole("heading", { name: /已暂停/ })).toBeVisible();
    await page.screenshot({ path: join(output, "translation-progress.png") });
    mock.options.delayMs = 600;
    await ai(page, "control", { job: interrupted.id, operation: "resume" });
    await expect
      .poll(async () => (await job(page, queued))?.active)
      .toBeGreaterThan(0);
    await stop(app, true);
    const restart = performance.now();
    app = await launch();
    page = app.page;
    mock.options.delayMs = 100;
    const recovered = await state(page, queued, "complete");
    expect(recovered.uncertain).toBeGreaterThan(0);
    const restored = await dbQuery<[number, number][]>(
      app.db,
      "SELECT id,generation FROM translation_units WHERE job_id=? AND state='done' ORDER BY id",
      [interrupted.id],
    );
    expect(restored.slice(0, checkpoint.length)).toEqual(checkpoint);
    metrics.recovery = {
      ms: performance.now() - restart,
      checkpoint: checkpoint.length,
      total: restored.length,
      uncertain: recovered.uncertain,
    };
    const newProfile = { ...profile, model: "fixture-replacement" };
    await ai(page, "save", { profile: newProfile, key: null, delete: false });
    const count = mock.stats.total;
    const lookup = await index(page, doc, 1, 1);
    const sentence = lookup.paragraphs[0]!.sentences[0]!;
    const began = performance.now();
    expect(
      await ai(page, "cached", {
        document: doc,
        target: sentence.id,
        kind: "sentence",
      }),
    ).toBe("这是用于验证映射的句子译文。");
    metrics.cacheMs = performance.now() - began;
    await page.locator(`a[href="#reader/${doc}"]`).click();
    await expect(page.locator(".pdfViewer canvas").first()).toBeVisible();
    const company = await uiWord(page, "The company", "launched", "启动");
    await expect(
      company.card.getByRole("heading", { name: "本地英汉词典" }),
    ).toBeVisible();
    await expect(
      company.card.getByRole("button", { name: /英式发音/ }).first(),
    ).toBeVisible();
    await page.screenshot({ path: join(output, "ai-context.png") });
    await page.keyboard.press("Escape");
    const rocket = await uiWord(page, "The rocket", "launched", "发射");
    expect(rocket.occurrence).not.toBe(company.occurrence);
    await page.keyboard.press("Escape");
    const newWord = await uiWord(page, "Zqxvior", "Zqxvior", "虚构粒子名称");
    await expect(
      newWord.card.getByText("本地词典未收录这个词。"),
    ).toBeVisible();
    metrics.wordPopupMs = [company.ms, rocket.ms, newWord.ms];
    expect(mock.stats.total - count).toBe(0);
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "返回书架" }).click();

    const cancel = await enqueue(page, queued, 1);
    await state(page, queued, "budget");
    await ai(page, "control", { job: cancel.id, operation: "cancel" });
    expect((await state(page, queued, "cancelled")).readable).toBe(true);
    mock.options.delayMs = 850;
    await ai(page, "save", {
      profile: { ...profile, parallel: 1, timeoutSeconds: 4 },
      key: null,
      delete: false,
    });
    const beforeCancel = mock.stats.total;
    const inflight = await enqueue(page, queued);
    await expect
      .poll(() => mock.stats.total, { intervals: [40, 80, 120] })
      .toBe(beforeCancel + 1);
    await ai(page, "control", { job: inflight.id, operation: "cancel" });
    await state(page, queued, "cancelled");
    await expect.poll(async () => (await job(page, queued))?.active).toBe(0);
    expect((await job(page, queued))?.wordsDone).toBe(0);
    expect(mock.stats.total).toBe(beforeCancel + 1);
    const signals = await ps("cmdkey /list");
    expect(signals.stdout.includes("EnglishReader/AI/")).toBe(true);
    for (const log of await readdir(join(app.root, "logs"))) {
      expect((await readFile(join(app.root, "logs", log))).includes(key)).toBe(
        false,
      );
    }
    for (const file of await readdir(join(app.root, "database"))) {
      if (file.startsWith("englishreader.sqlite3"))
        expect(
          (await readFile(join(app.root, "database", file))).includes(key),
        ).toBe(false);
    }
    for (const id of ids) await invoke(page, "delete_document", { id });
    for (const table of [
      "translation_jobs",
      "translation_sources",
      "translation_units",
      "translation_batches",
    ]) {
      const where = table === "translation_jobs" ? "id" : "job_id";
      expect(
        await dbQuery(
          app.db,
          `SELECT count(*) FROM ${table} WHERE ${where} IN (?, ?, ?, ?, ?)`,
          [a.id, b.id, interrupted.id, cancel.id, inflight.id],
        ),
      ).toEqual([[0]]);
    }
    await writeFile(
      join(output, "mock-metrics.json"),
      JSON.stringify(metrics, null, 2),
    );
  } finally {
    for (const id of ids)
      await invoke(app.page, "delete_document", { id }).catch(() => {});
    await restore(app, initial.profile, saved[0]?.[0], mock.baseUrl).catch(
      () => {},
    );
    await stop(app).catch(() => {});
    await mock.close();
  }
});
