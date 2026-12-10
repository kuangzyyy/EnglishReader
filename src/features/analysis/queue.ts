import { isTauri } from "@tauri-apps/api/core";
import { analysisApi } from "./api";
import type { Batch, LayoutResult } from "./batch";
import { ANALYZER_VERSION } from "./types";
import type { AnalysisJob, AnalysisStats, RawParagraph } from "./types";
import { toAppError } from "../../shared/ipc";

let stats: AnalysisStats[] = [];
const listeners = new Set<() => void>();
let active = false;
let scheduled = false;

export function getAnalysisStats() {
  return stats;
}
export function watchAnalysis(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

async function publish() {
  stats = await analysisApi.statuses();
  listeners.forEach((listener) => listener());
}

const giveUiTime = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const elapsed = (started: number) => Math.round(performance.now() - started);

async function extract(job: AnalysisJob) {
  const [{ loadPdf }, { extractPage }, { collectEvidence }] = await Promise.all(
    [import("../pdf/document"), import("./extract"), import("./layout")],
  );
  const task = loadPdf({ kind: "document", id: job.id }, job.bytes);
  try {
    const pdf = await task.promise;
    for (let start = job.extracted + 1; start <= job.pages; start += 8) {
      const started = performance.now();
      const pages = [];
      for (
        let page = start;
        page < Math.min(start + 8, job.pages + 1);
        page++
      ) {
        const raw = await extractPage(await pdf.getPage(page));
        pages.push({
          page,
          raw,
          evidence: collectEvidence(raw),
          characters: raw.items.reduce(
            (sum, item) => sum + item.text.trim().length,
            0,
          ),
        });
        await giveUiTime();
      }
      await analysisApi.extract(job.id, pages, elapsed(started));
      await publish();
    }
  } finally {
    await task.destroy();
  }
}

async function index(job: AnalysisJob) {
  const evidence = await analysisApi.evidence(job.id);
  const worker = new Worker(new URL("./layout.worker.ts", import.meta.url), {
    type: "module",
  });
  worker.postMessage({
    ...evidence,
    prefix: `${job.hash}:v${ANALYZER_VERSION}`,
  });
  let carry: RawParagraph[] = job.carry
    ? (JSON.parse(job.carry) as RawParagraph[])
    : [];
  let references = job.references;
  try {
    for (let start = job.indexed + 1; start <= job.pages; start += 5) {
      const started = performance.now();
      const end = Math.min(start + 4, job.pages);
      const rawStart = Math.min(start, carry[0]?.lines[0]?.page ?? start);
      const pages = await analysisApi.raw(job.id, rawStart, end);
      const batch: Batch = {
        pages,
        start,
        end,
        total: job.pages,
        carry,
        references,
      };
      const result = await new Promise<LayoutResult>((resolve, reject) => {
        worker.onmessage = ({ data }: MessageEvent<LayoutResult>) =>
          resolve(data);
        worker.onerror = (error) => reject(new Error(error.message));
        worker.onmessageerror = () =>
          reject(new Error("Unreadable layout result"));
        worker.postMessage({ batch });
      });
      carry = result.carry;
      references = result.references;
      await analysisApi.index(
        job.id,
        start,
        end,
        result.paragraphs,
        carry,
        references,
        elapsed(started),
      );
      await publish();
      await giveUiTime();
    }
  } finally {
    worker.terminate();
  }
}

export function scheduleAnalysis() {
  if (!isTauri()) return;
  scheduled = true;
  if (active) return;
  active = true;
  void (async () => {
    while (scheduled) {
      scheduled = false;
      await publish();
      for (
        let job = await analysisApi.next();
        job;
        job = await analysisApi.next()
      ) {
        try {
          if (job.extracted < job.pages) await extract(job);
          await index(job);
        } catch (failure) {
          console.warn("PDF analysis failed", failure);
          await analysisApi.fail(
            job.id,
            failure instanceof Error
              ? failure.message
              : toAppError(failure).message,
          );
          await publish();
        }
      }
    }
  })()
    .catch((failure: unknown) => console.warn("PDF analysis queue", failure))
    .finally(() => {
      active = false;
      if (scheduled) scheduleAnalysis();
    });
}

export async function retryAnalysis(id: number) {
  await analysisApi.retry(id);
  scheduleAnalysis();
}
