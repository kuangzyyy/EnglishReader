import { isTauri } from "@tauri-apps/api/core";
import {
  FolderOpen,
  LayoutGrid,
  Library,
  List,
  Pencil,
  Search,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { EmptyState } from "../../components/EmptyState";
import { toAppError } from "../../shared/ipc";
import { libraryApi } from "../../shared/library-api";
import type { LibraryDocument } from "../../shared/library-api";
import { Thumbnail } from "../pdf/Thumbnail";
import { AnalysisStatus } from "../analysis/status";
import {
  jobLabels,
  refreshJobs,
  translationApi,
  useJob,
} from "../translation/api";
import { JobProgress } from "../translation/TranslationGate";
import { aiMessage } from "../../shared/ipc";
import type { LibraryState } from "./useLibrary";

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});
const titleOrder = new Intl.Collator("zh-CN", {
  numeric: true,
  sensitivity: "base",
});
type SortOrder = "imported" | "recent" | "title";
type DialogState = { kind: "rename" | "delete"; document: LibraryDocument };

const comparators = {
  imported: (a: LibraryDocument, b: LibraryDocument) =>
    b.importedAt - a.importedAt || b.id - a.id,
  recent: (a: LibraryDocument, b: LibraryDocument) =>
    (b.lastReadAt ?? 0) - (a.lastReadAt ?? 0) || b.id - a.id,
  title: (a: LibraryDocument, b: LibraryDocument) =>
    titleOrder.compare(a.title, b.title) || b.id - a.id,
};

function date(value: number | null) {
  return value ? dateFormat.format(value * 1000) : "尚未阅读";
}

function size(bytes: number) {
  return bytes < 1024 * 1024
    ? `${(bytes / 1024).toFixed(1)} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function Book({
  book,
  onAction,
}: {
  book: LibraryDocument;
  onAction: (value: DialogState) => void;
}) {
  const job = useJob(book.id);
  const [translationError, setTranslationError] = useState("");
  const taskAction =
    job?.state === "paused"
      ? (["resume", "继续"] as const)
      : job?.state === "failed" || job?.state === "retry"
        ? (["retry", "重试"] as const)
        : job?.state === "running" || job?.state === "queued"
          ? (["pause", "暂停"] as const)
          : undefined;
  const percentage = book.lastPage
    ? Math.min(100, Math.round((book.lastPage / book.pageCount) * 100))
    : 0;
  return (
    <article className="panel book-card">
      <a className="book-open" href={`#reader/${book.id}`} title={book.title}>
        <Thumbnail id={book.id} page={1} bytes={book.byteSize} />
        <div className="book-details">
          <h2>{book.title}</h2>
          {book.author && <p className="book-author">{book.author}</p>}
          <p>
            {book.pageCount} 页 · {size(book.byteSize)}
          </p>
          <p aria-label="阅读进度">
            {book.lastPage
              ? `第 ${book.lastPage} / ${book.pageCount} 页 · ${percentage}%`
              : "尚未开始"}
          </p>
          <progress max="100" value={percentage} aria-label="阅读百分比" />
        </div>
      </a>
      <AnalysisStatus id={book.id} />
      <div className="analysis-status grid gap-1">
        <a
          href={`#translation/${book.id}`}
          aria-label={`翻译任务 ${book.title}`}
        >
          {job ? jobLabels[job.state] : "未翻译"} · 翻译任务
        </a>
        {job && <JobProgress job={job} />}
        {job && taskAction && (
          <button
            className="button justify-self-start"
            type="button"
            onClick={() => {
              setTranslationError("");
              void translationApi
                .control(job.id, taskAction[0])
                .then(refreshJobs, (failure: unknown) =>
                  setTranslationError(toAppError(failure).message),
                );
            }}
          >
            {taskAction[1]}
          </button>
        )}
        {job?.error && (
          <span className="text-error">{aiMessage(job.error)}</span>
        )}
        {translationError && (
          <p className="text-error" role="alert">
            {translationError}
          </p>
        )}
      </div>
      <div className="book-footer">
        <dl>
          <div>
            <dt>导入时间</dt>
            <dd>{date(book.importedAt)}</dd>
          </div>
          <div>
            <dt>最近阅读</dt>
            <dd>{date(book.lastReadAt)}</dd>
          </div>
        </dl>
        <div className="flex gap-1">
          <button
            className="icon-button"
            type="button"
            title="重命名"
            aria-label={`重命名 ${book.title}`}
            onClick={() => onAction({ kind: "rename", document: book })}
          >
            <Pencil size={16} />
          </button>
          <button
            className="icon-button"
            type="button"
            title="删除"
            aria-label={`删除 ${book.title}`}
            onClick={() => onAction({ kind: "delete", document: book })}
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>
    </article>
  );
}

function BookDialog({
  action,
  close,
  refresh,
}: {
  action: DialogState;
  close: () => void;
  refresh: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(action.document.title);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const deleting = action.kind === "delete";

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      if (deleting) await libraryApi.delete(action.document.id);
      else await libraryApi.rename(action.document.id, title);
      await refresh();
      close();
    } catch (failure) {
      setError(toAppError(failure).message);
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="app-dialog"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
      aria-labelledby="book-dialog-title"
    >
      <form onSubmit={(event) => void submit(event)} className="grid gap-4">
        <h2 id="book-dialog-title">{deleting ? "删除文档" : "重命名文档"}</h2>
        {deleting ? (
          <p>
            将从书架删除《{action.document.title}
            》及其阅读记录、书签、翻译缓存和 AI 伴读对话。外部原始文件会保留。
          </p>
        ) : (
          <label className="grid gap-2">
            书名
            <input
              className="field"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={250}
              required
            />
          </label>
        )}
        {error && (
          <p role="alert" className="text-error">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            className="button"
            type="button"
            disabled={busy}
            onClick={close}
          >
            取消
          </button>
          <button
            className={
              deleting ? "button button-danger" : "button button-primary"
            }
            disabled={busy || (!deleting && !title.trim())}
          >
            {deleting ? "删除文档" : "保存"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function LibraryPage({ state }: { state: LibraryState }) {
  const [search, setSearch] = useState("");
  const [order, setOrder] = useState<SortOrder>("imported");
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [dialog, setDialog] = useState<DialogState>();
  const query = search.trim().toLocaleLowerCase();
  const books = state.documents
    .filter((document) => document.title.toLocaleLowerCase().includes(query))
    .sort(comparators[order]);

  return (
    <>
      <div className="library-tools">
        <label className="library-search">
          <Search size={17} aria-hidden="true" />
          <input
            aria-label="搜索书名"
            placeholder="搜索书名"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <select
          className="field"
          aria-label="书架排序"
          value={order}
          onChange={(event) => setOrder(event.target.value as SortOrder)}
        >
          <option value="imported">最近导入</option>
          <option value="recent">最近阅读</option>
          <option value="title">按书名</option>
        </select>
        <div className="segmented" role="group" aria-label="书架视图">
          <button
            className="icon-button"
            aria-label="网格视图"
            aria-pressed={layout === "grid"}
            onClick={() => setLayout("grid")}
          >
            <LayoutGrid size={17} />
          </button>
          <button
            className="icon-button"
            aria-label="列表视图"
            aria-pressed={layout === "list"}
            onClick={() => setLayout("list")}
          >
            <List size={19} />
          </button>
        </div>
        <button
          className="button button-primary ml-auto"
          disabled={!isTauri() || state.importing}
          data-tour="import"
          onClick={() => void state.pick()}
        >
          <FolderOpen size={18} />
          {state.importing ? "正在导入…" : "导入 PDF"}
        </button>
      </div>
      {state.error && (
        <div className="library-feedback" role="alert">
          {state.error}{" "}
          <button className="button" onClick={() => void state.refresh()}>
            重试
          </button>
        </div>
      )}
      {state.notice && (
        <p className="library-feedback" role="status">
          {state.notice}
        </p>
      )}
      {state.issues.length > 0 && (
        <ul className="library-errors">
          {state.issues.map((issue, index) => (
            <li key={`${index}:${issue}`}>{issue}</li>
          ))}
        </ul>
      )}
      {state.loading ? (
        <p role="status">正在读取书架…</p>
      ) : books.length > 0 ? (
        <div className={`books books-${layout}`}>
          {books.map((book) => (
            <Book key={book.id} book={book} onAction={setDialog} />
          ))}
        </div>
      ) : (
        <EmptyState
          icon={Library}
          title={search ? "没有符合条件的文档" : "书架为空"}
          detail={
            search
              ? "换一个书名关键词试试。"
              : isTauri()
                ? "选择 PDF，或把一个或多个文件拖到窗口中。"
                : "在 Windows 桌面应用中导入 PDF。"
          }
        />
      )}
      {dialog && (
        <BookDialog
          action={dialog}
          close={() => setDialog(undefined)}
          refresh={state.refresh}
        />
      )}
    </>
  );
}
