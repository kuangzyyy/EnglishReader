import { useSyncExternalStore } from "react";
import { getAnalysisStats, retryAnalysis, watchAnalysis } from "./queue";

export function useAnalysisStatus(id: number) {
  return useSyncExternalStore(watchAnalysis, () =>
    getAnalysisStats().find((entry) => entry.id === id),
  );
}

export function AnalysisStatus({ id }: { id: number }) {
  const job = useAnalysisStatus(id);
  if (!job) return null;
  const labels = {
    queued: "等待解析",
    extracting: "提取文本",
    indexing: "建立索引",
    ready: "文本索引可用",
    scan: "扫描版，无文本索引",
    failed: "文本解析失败",
  };
  return (
    <div className="analysis-status" data-analysis-status={job.status}>
      <span>
        {labels[job.status]}
        {job.status === "extracting" && ` ${job.extracted}/${job.pages}`}
        {job.status === "indexing" && ` ${job.indexed}/${job.pages}`}
      </span>
      {job.status === "failed" && (
        <button
          type="button"
          className="icon-button"
          title={job.error ?? undefined}
          onClick={() => void retryAnalysis(id).catch(console.warn)}
        >
          重试
        </button>
      )}
    </div>
  );
}
