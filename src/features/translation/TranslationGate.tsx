import { ArrowLeft, BookOpen, Languages } from "lucide-react";
import { useState } from "react";
import { aiMessage, toAppError } from "../../shared/ipc";
import { AnalysisStatus, useAnalysisStatus } from "../analysis/status";
import { jobLabels, refreshJobs, translationApi } from "./api";
import type { Estimate, Job, Operation, Scope } from "./api";

const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });
const show = (value: number | null) =>
  value === null ? "未知" : number.format(value);

function Exclusions({ scope }: { scope: Scope }) {
  return (
    <ul className="grid gap-1 text-sm text-muted">
      {scope.scanPages.length > 0 && (
        <li>第 {scope.scanPages.join("、")} 页无文本层，仅可预览。</li>
      )}
      {scope.formulae > 0 && <li>保留 {scope.formulae} 处纯数学公式原样。</li>}
      {!!scope.preservedCredits && (
        <li>保留 {scope.preservedCredits} 处首页作者署名。</li>
      )}
      {!!scope.preservedData && (
        <li>保留 {scope.preservedData} 处网址、公式片段或表格数据。</li>
      )}
      {scope.graphicPages.length > 0 && (
        <li>
          {scope.graphicPages.length}{" "}
          页含图片。图片像素不进入翻译，图注等可提取文字纳入处理。
        </li>
      )}
      {scope.unreadable > 0 && <li>{scope.unreadable} 处文本无法可靠识别。</li>}
    </ul>
  );
}

export function JobProgress({ job }: { job: Job }) {
  const total = job.scope.sentences;
  const done = job.sentencesDone;
  return (
    <progress
      aria-label="翻译总进度"
      value={done}
      max={total || 1}
      className="w-full"
    />
  );
}

const operations: Partial<Record<Job["state"], [Operation, string][]>> = {
  queued: [
    ["pause", "暂停"],
    ["cancel", "取消任务"],
  ],
  running: [
    ["pause", "暂停"],
    ["cancel", "取消任务"],
  ],
  paused: [
    ["resume", "继续"],
    ["cancel", "取消任务"],
  ],
  retry: [
    ["pause", "暂停"],
    ["retry", "立即重试"],
    ["cancel", "取消任务"],
  ],
  failed: [
    ["retry", "重试未完成批次"],
    ["cancel", "结束任务"],
  ],
  budget: [
    ["lift_budget", "解除预算并继续"],
    ["cancel", "取消任务"],
  ],
};

export function TranslationGate({
  id,
  title,
  job,
  error: statusError,
}: {
  id: number;
  title?: string;
  job?: Job;
  error?: string;
}) {
  const analysis = useAnalysisStatus(id);
  const [quote, setQuote] = useState<Estimate>();
  const [consent, setConsent] = useState(false);
  const [tokenLimit, setTokenLimit] = useState("");
  const [costLimit, setCostLimit] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [needsSettings, setNeedsSettings] = useState(false);

  async function update(operation: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    setNeedsSettings(false);
    try {
      await operation();
    } catch (failure) {
      const problem = toAppError(failure);
      setNeedsSettings(
        problem.code === "ai_config" || problem.code === "ai_auth",
      );
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }

  function control(operation: Operation, task: Job) {
    if (
      operation === "cancel" &&
      !window.confirm("停止此任务？已经发出的请求可能产生费用。")
    )
      return;
    if (
      operation === "lift_budget" &&
      !window.confirm("确认解除预算限制并发送剩余请求？服务商可能继续收费。")
    )
      return;
    void update(async () => {
      await translationApi.control(task.id, operation);
      await refreshJobs();
    });
  }

  const canStart =
    analysis?.status === "ready" &&
    !job?.readable &&
    (!job || ["cancelled", "failed", "partial"].includes(job.state));
  return (
    <main
      className="mx-auto grid max-w-4xl gap-4 p-6"
      aria-label="翻译任务详情"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <a className="button" href="#library">
          <ArrowLeft size={16} /> 返回书架
        </a>
        <a className="button" href={`#preview/${id}`}>
          <BookOpen size={16} /> 预览原始 PDF
        </a>
      </header>
      <section className="panel grid gap-4 p-6">
        <div className="grid gap-2">
          <div className="flex items-center gap-2 text-accent">
            <Languages size={20} /> 全文翻译
          </div>
          <h1 className="break-words">{title ?? `文档 ${id}`}</h1>
          <p className="text-muted">
            全文译文通过完整性检查后，即可离线查句和中英对照阅读。
          </p>
          {job &&
            ["failed", "cancelled", "partial"].includes(job.state) &&
            !job.readable && (
              <p className="text-sm text-muted">
                已保存的有效译文可用于补译。可在{" "}
                <a href="#settings">软件设置</a>{" "}
                更换模型，再回来估算并确认剩余任务。
              </p>
            )}
          <AnalysisStatus id={id} />
          {analysis?.status === "scan" && (
            <p role="status">
              该文档没有可提取的文本。可以预览原始页面，第一版不支持 OCR
              和全文翻译。
            </p>
          )}
          {job?.readable && (
            <a
              className="button button-primary justify-self-start"
              href={`#reader/${id}`}
            >
              进入正式阅读
            </a>
          )}
        </div>
        {job && (
          <div
            data-translation-state={job.state}
            className="grid gap-3 rounded-md border border-line p-4"
          >
            <h2>
              {jobLabels[job.state]} · {job.model}
            </h2>
            <JobProgress job={job} />
            <dl className="storage-details">
              <div>
                <dt>句子译文</dt>
                <dd>
                  {number.format(job.sentencesDone)} /{" "}
                  {number.format(job.scope.sentences)}
                </dd>
              </div>
              <div>
                <dt>批次与请求</dt>
                <dd>
                  当前批次 {job.currentBatch ?? "—"} · 在途 {job.active} ·
                  已派发 {job.requests} · 异常 {job.failedRequests} · 重试{" "}
                  {job.retries}
                </dd>
              </div>
              <div>
                <dt>服务商返回的 Token</dt>
                <dd>
                  输入 {show(job.inputTokens)} · 输出 {show(job.outputTokens)}
                  {job.unknownUsage > 0 && ` · ${job.unknownUsage} 批用量未知`}
                </dd>
              </div>
              {job.cost !== null && (
                <div>
                  <dt>按已返回用量计算的参考费用</dt>
                  <dd>{show(job.cost)}</dd>
                </div>
              )}
            </dl>
            <Exclusions scope={job.scope} />
            {job.uncertain > 0 && (
              <p className="text-muted">
                {job.uncertain} 批请求的结果未获确认，服务商可能已经计费。
              </p>
            )}
            {job.error && (
              <p className="text-error" role="status">
                {aiMessage(job.error)}
              </p>
            )}
            {job.state === "paused" && (
              <p className="text-muted">
                已发出的请求如正常返回，验证后的结果会保存。
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {operations[job.state]?.map(([operation, label]) => (
                <button
                  type="button"
                  className="button"
                  key={operation}
                  disabled={busy}
                  onClick={() => control(operation, job)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
        {canStart && !quote && (
          <button
            className="button button-primary justify-self-start"
            disabled={busy}
            type="button"
            onClick={() =>
              void update(async () => {
                setQuote(await translationApi.estimate(id));
                setConsent(false);
              })
            }
          >
            {job ? "估算剩余翻译" : "估算全文翻译"}
          </button>
        )}
        {canStart && quote && (
          <form
            className="grid gap-4 rounded-md border border-line p-4"
            onSubmit={(event) => {
              event.preventDefault();
              void update(async () => {
                await translationApi.start(
                  id,
                  quote.profileId,
                  consent,
                  Boolean(job),
                  tokenLimit ? Number(tokenLimit) : null,
                  costLimit ? Number(costLimit) : null,
                );
                setQuote(undefined);
                await refreshJobs();
              });
            }}
          >
            <h2>发送范围与预估用量</h2>
            <p className="text-muted break-all">
              目标服务 {quote.baseUrl} · 模型 {quote.model}
            </p>
            <p>
              {quote.scope.pages} 页 · {number.format(quote.scope.characters)}{" "}
              字符 · {number.format(quote.scope.sentences)} 个句子
            </p>
            <p>
              估算输入 {show(quote.estimate.input)} Token · 估算输出{" "}
              {show(quote.estimate.output)} Token · 约{" "}
              {show(quote.estimate.batches)} 批
            </p>
            {quote.estimate.cost !== null && (
              <p>按设置中的单价估算费用 {show(quote.estimate.cost)}</p>
            )}
            <Exclusions scope={quote.scope} />
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1">
                Token 预算（选填）
                <input
                  className="field"
                  type="number"
                  min="1"
                  max="1000000000"
                  value={tokenLimit}
                  onChange={(event) => setTokenLimit(event.target.value)}
                />
              </label>
              {quote.priceConfigured && (
                <label className="grid gap-1">
                  费用预算（选填）
                  <input
                    className="field"
                    type="number"
                    min="0.000001"
                    max="1000000"
                    step="any"
                    value={costLimit}
                    onChange={(event) => setCostLimit(event.target.value)}
                  />
                </label>
              )}
            </div>
            <p className="text-sm text-muted">
              预算在请求发送前按已知用量和在途估算检查。实际分词及计费规则因服务商而异，已发送请求和重试仍可能产生费用。
            </p>
            <label className="flex items-start gap-2">
              <input
                className="mt-1"
                type="checkbox"
                required
                checked={consent}
                onChange={(event) => setConsent(event.target.checked)}
              />
              我同意将此 PDF 中可提取的文本、文档标题和必要的上下文发送给上述 AI
              服务，并了解可能产生费用。
            </label>
            <div className="flex gap-2">
              <button
                className="button button-primary"
                type="submit"
                disabled={busy || !consent}
              >
                {job ? "确认翻译剩余内容" : "确认开始翻译"}
              </button>
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => setQuote(undefined)}
              >
                返回
              </button>
            </div>
          </form>
        )}
        {(statusError || error) && (
          <p className="text-error" role="alert">
            {error || statusError}
          </p>
        )}
        {needsSettings && (
          <a className="button justify-self-start" href="#settings">
            前往 AI 服务设置
          </a>
        )}
      </section>
    </main>
  );
}
