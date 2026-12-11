import { isTauri } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { desktopCommand, toAppError } from "../../shared/ipc";

export interface Profile {
  baseUrl: string;
  model: string;
  localHttp: boolean;
  parallel: number;
  timeoutSeconds: number;
  retries: number;
  contextTokens: number;
  outputTokens: number;
  inputPrice: number | null;
  outputPrice: number | null;
  jsonMode: boolean;
  jsonSchema: boolean;
  disableThinking: boolean;
}

export interface Scope {
  pages: number;
  characters: number;
  sentences: number;
  words: number;
  scanPages: number[];
  graphicPages: number[];
  formulae: number;
  preservedCredits?: number;
  unreadable: number;
}

export interface Estimate {
  scope: Scope;
  estimate: {
    input: number;
    output: number;
    batches: number;
    cost: number | null;
  };
  baseUrl: string;
  model: string;
  profileId: string;
  priceConfigured: boolean;
}

export const jobLabels = {
  queued: "等待翻译",
  running: "正在翻译",
  paused: "已暂停",
  retry: "等待重试",
  budget: "达到预算限制",
  failed: "翻译失败",
  cancelled: "已取消",
  partial: "部分内容不可处理",
  complete: "翻译完成",
};

export interface Job {
  id: number;
  document: number;
  state: keyof typeof jobLabels;
  scope: Scope;
  estimate: Estimate["estimate"];
  error: string | null;
  readable: boolean;
  model: string;
  sentencesDone: number;
  wordsDone: number;
  requests: number;
  active: number;
  uncertain: number;
  failedRequests: number;
  retries: number;
  inputTokens: number | null;
  outputTokens: number | null;
  unknownUsage: number;
  currentBatch: number | null;
  cost: number | null;
}

export type Operation = "pause" | "resume" | "retry" | "cancel" | "lift_budget";

function call<T>(action: string, args?: Record<string, unknown>) {
  return desktopCommand<T>("ai_request", { request: { action, ...args } });
}

export const translationApi = {
  settings: () => call<{ profile: Profile; hasKey: boolean }>("settings"),
  save: (profile: Profile, key: string | null, remove = false) =>
    call<void>("save", { profile, key, delete: remove }),
  test: (profile: Profile, key: string | null) =>
    call<boolean>("test", { profile, key }),
  estimate: (document: number) => call<Estimate>("estimate", { document }),
  start: (
    document: number,
    profileId: string,
    confirmed: boolean,
    replace: boolean,
    tokenLimit: number | null,
    costLimit: number | null,
  ) =>
    call<number>("start", {
      request: {
        document,
        profileId,
        confirmed,
        replace,
        tokenLimit,
        costLimit,
      },
    }),
  statuses: () => call<Job[]>("statuses"),
  control: (job: number, operation: Operation) =>
    call<void>("control", { job, operation }),
  cached: (document: number, target: string, kind: "word" | "sentence") =>
    call<string | null>("cached", { document, target, kind }),
};

let snapshot: { jobs?: Job[]; error?: string } = {};
let pending: Promise<void> | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function refreshJobs() {
  if (!isTauri()) return Promise.resolve();
  pending ??= translationApi
    .statuses()
    .then(
      (jobs) => {
        snapshot = { jobs };
      },
      (error: unknown) => {
        snapshot = { error: toAppError(error).message };
      },
    )
    .finally(() => {
      pending = undefined;
      for (const listener of listeners) listener();
    });
  return pending;
}

export function scheduleJobs() {
  if (!isTauri()) return;
  void refreshJobs();
  const timer = window.setInterval(() => void refreshJobs(), 1100);
  return () => window.clearInterval(timer);
}

export function useJobs() {
  return useSyncExternalStore(subscribe, () => snapshot);
}

export function useJob(id: number) {
  return useSyncExternalStore(subscribe, () =>
    snapshot.jobs?.find((job) => job.document === id),
  );
}
