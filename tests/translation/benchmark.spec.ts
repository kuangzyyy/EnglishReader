import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { Profile } from "../../src/features/translation/api";
import { startMock } from "./mock";
import { allocatedBytes, sampleWorkingSet } from "./measurement";
import {
  ai,
  dbQuery,
  enqueue,
  importFiles,
  indexed,
  invoke,
  launch,
  output,
  restore,
  state,
  stop,
} from "./native";

test("密集英文与 ACL 双栏论文的真实桌面 Mock 性能", async () => {
  const mock = await startMock("");
  mock.options.requireKey = false;
  mock.options.delayMs = 120;
  const app = await launch();
  const initial = await ai<{ profile: Profile }>(app.page, "settings");
  const saved = await dbQuery<[[string]]>(
    app.db,
    "SELECT value FROM app_metadata WHERE key='ai_profile'",
  );
  const ids: number[] = [];
  try {
    const { page } = app;
    await ai(page, "save", {
      profile: {
        ...initial.profile,
        baseUrl: mock.baseUrl,
        model: "mock-dense",
        localHttp: true,
        parallel: 3,
        timeoutSeconds: 5,
        retries: 2,
        contextTokens: 8192,
        outputTokens: 2048,
        inputPrice: 1,
        outputPrice: 2,
        jsonMode: false,
        jsonSchema: false,
        disableThinking: false,
      },
      key: null,
      delete: false,
    });
    ids.push(
      ...(await importFiles(app, [
        resolve(".tmp/stage3/dense-multi-news.pdf"),
        resolve(".tmp/pdf-stage2/references/acl-2024.pdf"),
      ])),
    );
    const indexes = await Promise.all(ids.map((id) => indexed(page, id)));
    expect(indexes[0]!.characters).toBeGreaterThan(20_000);
    const baseline = await allocatedBytes(app.db);
    const finishMeasurement = await sampleWorkingSet(app.pid);
    const begin = performance.now();
    const completeMs = new Map<number, number>();
    try {
      const quotes = await Promise.all(ids.map((id) => enqueue(page, id)));
      const search = page.getByRole("textbox", { name: "搜索书名" });
      const inputAt = performance.now();
      await search.fill("dense");
      await expect(search).toHaveValue("dense");
      const inputMs = performance.now() - inputAt;
      await search.fill("");
      const completed = await Promise.all(
        ids.map(async (id) => {
          // A PDF with a visual-only or undecodable page can end as partial.
          const quote = quotes[ids.indexOf(id)]!.quote.scope;
          const ending = await state(
            page,
            id,
            quote.scanPages.length || quote.unreadable ? "partial" : "complete",
            350_000,
          );
          completeMs.set(id, performance.now() - begin);
          return ending;
        }),
      );
      const measured = mock.stats.requests.map(
        ({ payload, input, output, ms }) => ({
          document: payload.document,
          sentences: payload.targets.filter((t) => t.kind === "s").length,
          words: payload.targets.filter((t) => t.kind === "w").length,
          input,
          output,
          ms,
        }),
      );
      const totals = measured.reduce(
        (out, batch) => ({
          sentences: out.sentences + batch.sentences,
          words: out.words + batch.words,
          input: out.input + batch.input,
          output: out.output + batch.output,
          ms: out.ms + batch.ms,
        }),
        { sentences: 0, words: 0, input: 0, output: 0, ms: 0 },
      );
      const batches = measured.length;
      const report = {
        documents: completed,
        quotes,
        elapsedMs: performance.now() - begin,
        inputMs,
        mockMaxConcurrent: mock.stats.max,
        perDocumentMs: ids.map((id) => completeMs.get(id)),
        databaseGrowthBytes: (await allocatedBytes(app.db)) - baseline,
        ...(await finishMeasurement()),
        batches,
        totals,
        averages: Object.fromEntries(
          Object.entries(totals).map(([key, value]) => [key, value / batches]),
        ),
        batchLatencyP95Ms: measured
          .map((batch) => batch.ms)
          .sort((a, b) => a - b)[Math.ceil(batches * 0.95) - 1],
      };
      await writeFile(
        join(output, "dense-mock-metrics.json"),
        JSON.stringify(report, null, 2),
      );
    } finally {
      await finishMeasurement();
    }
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
