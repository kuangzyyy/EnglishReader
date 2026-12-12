import { useState } from "react";
import { toAppError } from "../../shared/ipc";
import { vocabulary } from "./api";
import type { Filter, Format } from "./api";

type Scope = "all" | "search" | "selection";

export function ExportForm({
  filter,
  selected,
  matched,
  total,
  report,
}: {
  filter: (scope: Scope) => Filter;
  selected: number;
  matched: number;
  total: number;
  report: (text: string) => void;
}) {
  const [scope, setScope] = useState<Scope>(selected ? "selection" : "all");
  const [format, setFormat] = useState<Format>("csv");
  const [date, setDate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const count = { all: total, search: matched, selection: selected }[scope];
  return (
    <form
      className="vocabulary-form panel"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        report("");
        void vocabulary
          .export(filter(scope), format, date)
          .then(
            (saved) => {
              if (saved) report("生词表已保存。");
            },
            (failure: unknown) => setError(toAppError(failure).message),
          )
          .finally(() => setBusy(false));
      }}
    >
      <select
        className="field"
        value={scope}
        aria-label="导出范围"
        disabled={busy}
        onChange={(event) => setScope(event.currentTarget.value as Scope)}
      >
        <option value="all">全部单词</option>
        <option value="search">搜索结果</option>
        <option value="selection">选中单词</option>
      </select>
      <select
        className="field"
        value={format}
        aria-label="导出格式"
        disabled={busy}
        onChange={(event) => setFormat(event.currentTarget.value as Format)}
      >
        <option value="csv">CSV</option>
        <option value="xlsx">Excel（.xlsx）</option>
        <option value="print">A4 打印或 PDF</option>
      </select>
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={date}
          disabled={busy}
          onChange={(event) => setDate(event.currentTarget.checked)}
        />{" "}
        包含收藏时间
      </label>
      <button
        type="submit"
        className="button button-primary"
        disabled={!count || busy}
      >
        {busy ? "正在准备…" : format === "print" ? "打开打印预览" : "保存文件"}
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
