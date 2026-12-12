import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { Profile } from "../../src/features/translation/api";
import { allocatedBytes, sampleWorkingSet } from "./measurement";
import {
  ai,
  dbQuery,
  enqueue,
  fixtures,
  importFiles,
  index,
  indexed,
  invoke,
  job as currentJob,
  launch,
  output,
  restore,
  stop,
} from "./native";

test("本机真实模型完整翻译单栏短文、技术长句和双栏 AI 样本", async () => {
  const baseUrl = process.env.ENGLISHREADER_LOCAL_AI_URL;
  if (!baseUrl || !/^http:\/\/127\.0\.0\.1:\d+\/v1\/?$/.test(baseUrl)) {
    throw new Error(
      "Set ENGLISHREADER_LOCAL_AI_URL to a locally running Ollama-compatible endpoint before selecting this test.",
    );
  }
  const extra = process.env.ENGLISHREADER_LOCAL_AI_EXTRA_FILES
    ? (JSON.parse(process.env.ENGLISHREADER_LOCAL_AI_EXTRA_FILES) as string[])
    : [];
  const extraOnly = process.env.ENGLISHREADER_LOCAL_AI_EXTRA_ONLY === "1";
  const resumed = process.env.ENGLISHREADER_LOCAL_AI_RESUME_FIXTURES === "1";
  const reportName = extraOnly
    ? "real-model-extra.json"
    : "real-model-metrics.json";
  if (extraOnly && extra.length === 0)
    throw new Error("Provide at least one supplemental PDF.");
  if (extra.length) test.setTimeout(2_400_000);
  const app = await launch();
  const initial = await ai<{ profile: Profile }>(app.page, "settings");
  const prior = await dbQuery<[[string]]>(
    app.db,
    "SELECT value FROM app_metadata WHERE key='ai_profile'",
  );
  const ids: number[] = [];
  let finishMeasurement:
    Awaited<ReturnType<typeof sampleWorkingSet>> | undefined;
  try {
    const page = app.page;
    const profile: Profile = {
      ...initial.profile,
      baseUrl,
      model: process.env.ENGLISHREADER_LOCAL_AI_MODEL ?? "qwen3:8b",
      localHttp: true,
      parallel: 1,
      timeoutSeconds: 110,
      retries: 3,
      contextTokens: 4096,
      outputTokens: 2200,
      inputPrice: null,
      outputPrice: null,
      jsonMode: true,
      jsonSchema: true,
      disableThinking: true,
    };
    await ai(page, "save", { profile, key: null, delete: false });
    expect(await ai(page, "test", { profile, key: null })).toBe(true);
    const dense = process.env.ENGLISHREADER_LOCAL_AI_DENSE_FILE;
    const defaults = [
      join(fixtures, "Translation Local Model Fixture.pdf"),
      join(fixtures, "Translation AI Paper Fixture.pdf"),
      ...(dense ? [resolve(dense)] : []),
    ];
    const samples = [
      ...(extraOnly ? [] : defaults),
      ...extra.map((file) => resolve(file)),
    ];
    ids.push(...(await importFiles(app, samples, resumed)));
    for (const id of ids) await indexed(page, id);
    const before = await allocatedBytes(app.db);
    finishMeasurement = await sampleWorkingSet(app.pid);
    const started = performance.now();
    const timing = new Map<number, number>();
    const estimates = await Promise.all(
      ids.map(async (id) => {
        const prior = resumed ? await currentJob(page, id) : undefined;
        if (prior?.state === "failed")
          await ai(page, "control", { job: prior.id, operation: "retry" });
        return enqueue(page, id);
      }),
    );
    const finished = await Promise.all(
      ids.map(async (id) => {
        await expect
          .poll(async () => (await currentJob(page, id))?.state, {
            timeout: extra.length ? 2_100_000 : 300_000,
          })
          .toMatch(/^(complete|partial|failed)$/);
        const task = (await currentJob(page, id))!;
        timing.set(id, performance.now() - started);
        return task;
      }),
    );
    const report = [];
    for (const [position, id] of ids.entries()) {
      const job = finished[position]!;
      const idx = await index(page, id, 1, job.scope.pages);
      const targets = new Set(
        (
          await dbQuery<[string][]>(
            app.db,
            "SELECT id FROM translation_sources WHERE job_id=? AND kind='sentence'",
            [job.id],
          )
        ).flat(),
      );
      const sentences: { source: string; translation: unknown }[] = [];
      for (const paragraph of idx.paragraphs) {
        for (const sentence of paragraph.sentences) {
          if (!targets.has(sentence.id)) continue;
          sentences.push({
            source: paragraph.text.slice(sentence.from, sentence.to),
            translation: (
              await invoke<{ translation: string | null }>(
                page,
                "read_local_translation",
                {
                  request: {
                    action: "sentence",
                    document: id,
                    id: sentence.id,
                  },
                },
              )
            ).translation,
          });
        }
      }
      const batches = await dbQuery(
        app.db,
        "SELECT status,inputs,outputs,latency_ms,count,sentences,retries,error,reasoning FROM translation_batches WHERE job_id=? ORDER BY id",
        [job.id],
      );
      const failedTargets = await dbQuery(
        app.db,
        "SELECT s.kind,json_extract(u.source,'$.text'),u.attempt FROM translation_units u JOIN translation_sources s ON s.job_id=u.job_id AND s.id=u.target WHERE u.job_id=? AND u.state='failed' ORDER BY u.id",
        [job.id],
      );
      const persisted = await dbQuery<[number, number][]>(
        app.db,
        "SELECT count(DISTINCT target),sum(generation IS NULL) FROM translation_units WHERE job_id=? AND state='done'",
        [job.id],
      );
      report.push({
        job,
        sample: samples[position]!.split(/[\\/]/).at(-1),
        estimate: estimates[position]!.quote.estimate,
        ms: timing.get(id),
        sentences,
        batches,
        failedTargets,
        persistedTargets: persisted[0]?.[0] ?? 0,
        localUnits: persisted[0]?.[1] ?? 0,
      });
    }
    const memory = await finishMeasurement();
    finishMeasurement = undefined;
    await writeFile(
      join(output, reportName),
      JSON.stringify(
        {
          model: profile.model,
          resumed,
          documents: report,
          ...memory,
          databaseGrowthBytes: (await allocatedBytes(app.db)) - before,
        },
        null,
        2,
      ),
    );
    for (const item of report) {
      expect(item.job.state).toBe("complete");
      expect(item.job.sentencesDone).toBe(item.job.scope.sentences);
      expect(item.job.inputTokens).toBeGreaterThan(0);
    }
  } finally {
    await finishMeasurement?.();
    if (!resumed) {
      for (const id of ids)
        await invoke(app.page, "delete_document", { id }).catch(() => {});
    }
    await restore(app, initial.profile, prior[0]?.[0], baseUrl).catch(() => {});
    await stop(app).catch(() => {});
  }
});
