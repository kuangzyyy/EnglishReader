import { X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { toAppError } from "../../shared/ipc";
import { libraryApi } from "../../shared/library-api";
import type { Progress, ReadingDocument } from "../../shared/library-api";
import { loadPdf } from "../pdf/document";
import { pdfErrorMessage } from "../pdf/errors";
import { ReaderSidebar } from "./ReaderSidebar";
import type { SideTab } from "./ReaderSidebar";
import { ReaderToolbar } from "./ReaderToolbar";
import { createViewer } from "./viewer";
import { DebugPanel } from "../analysis/DebugPanel";
import { DictionaryLayer } from "../dictionary/DictionaryLayer";
import type { FindState, OutlineNode, Viewer } from "./viewer";
import "pdfjs-dist/web/pdf_viewer.css";

const emptyPosition = { page: 1, pdfX: null, pdfY: null };
const initialProgress: Progress = {
  ...emptyPosition,
  scale: 1,
  zoomMode: "page-width",
  readingMode: "continuous",
  rotation: 0,
};
const emptyMatches: FindState = { total: 0, current: 0, pages: [] };
const saveOperations = new Map<number, Promise<void>>();

function saveProgress(id: number, progress: Progress) {
  const queued = (saveOperations.get(id) ?? Promise.resolve())
    .catch(() => {})
    .then(() => libraryApi.saveProgress(id, progress));
  saveOperations.set(id, queued);
  const remove = () => {
    if (saveOperations.get(id) === queued) saveOperations.delete(id);
  };
  void queued.then(remove, remove);
  return queued;
}

export function DocumentReader({
  id,
  formal,
}: {
  id: number;
  formal: boolean;
}) {
  const [record, setRecord] = useState<ReadingDocument>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void (saveOperations.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(() => libraryApi.open(id))
      .then(
        (result) => {
          if (current) setRecord(result);
        },
        (error: unknown) => {
          if (current) setError(toAppError(error).message);
        },
      );
    return () => {
      current = false;
    };
  }, [id]);

  return record ? (
    <DocumentSession record={record} formal={formal} />
  ) : (
    <main className="reader-opening">
      <a className="button" href="#library">
        返回书架
      </a>
      <p role={error ? "alert" : "status"}>{error || "正在打开文档…"}</p>
    </main>
  );
}

function DocumentSession({
  record,
  formal,
}: {
  record: ReadingDocument;
  formal: boolean;
}) {
  const { document, progress: initial } = record;
  const id = document.id;
  const container = useRef<HTMLDivElement>(null);
  const element = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer>(null);
  const pending = useRef<Progress | undefined>(undefined);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const textPages = useRef(new Map<number, boolean>());

  const [progress, setProgress] = useState(initial ?? initialProgress);
  const [bookmarks, setBookmarks] = useState(record.bookmarks);
  const [outline, setOutline] = useState<OutlineNode[]>([]);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [tab, setTab] = useState<SideTab>("outline");
  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(false);
  const [focused, setFocused] = useState(false);
  const [ready, setReady] = useState(false);
  const [debug, setDebug] = useState(false);
  const [dictionary, setDictionary] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [scanPage, setScanPage] = useState<number>();
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState(emptyMatches);
  const closeDictionary = useCallback(() => setDictionary(false), []);

  const flush = useCallback(() => {
    clearTimeout(saveTimer.current);
    const saved = pending.current;
    pending.current = undefined;
    if (saved) return saveProgress(id, saved);
    return saveOperations.get(id) ?? Promise.resolve();
  }, [id]);

  useEffect(() => {
    const viewport = container.current;
    const pages = element.current;
    if (!viewport || !pages) return;
    const controller = new AbortController();
    const reportError = (failure: unknown) => {
      if (!controller.signal.aborted) setError(pdfErrorMessage(failure));
    };
    const task = loadPdf(
      { kind: "document", id },
      document.byteSize,
      reportError,
    );

    void task.promise
      .then(async (document) => {
        if (controller.signal.aborted) return;
        const instance = await createViewer(
          viewport,
          pages,
          document,
          initial,
          {
            ready: () => setReady(true),
            changed: (next) => {
              if (controller.signal.aborted) return;
              setProgress((value) =>
                value.page === next.page &&
                value.scale === next.scale &&
                value.zoomMode === next.zoomMode &&
                value.rotation === next.rotation &&
                value.readingMode === next.readingMode
                  ? value
                  : next,
              );
              pending.current = next;
              clearTimeout(saveTimer.current);
              saveTimer.current = setTimeout(
                () => void flush().catch(reportError),
                220,
              );
            },
            results: setMatches,
            error: reportError,
          },
          controller.signal,
        );
        if (controller.signal.aborted) {
          instance.destroy();
          return;
        }
        viewer.current = instance;
        setPdf(document);
        void document
          .getOutline()
          .then((items) => {
            if (!controller.signal.aborted)
              setOutline((items ?? []) as OutlineNode[]);
          })
          .catch(() => {});
      })
      .catch(reportError);

    const saveWhenHidden = () => {
      if (window.document.visibilityState === "hidden")
        void flush().catch(reportError);
    };
    window.document.addEventListener("visibilitychange", saveWhenHidden);
    const stopCloseListener = getCurrentWindow().onCloseRequested(async () => {
      await flush().catch(reportError);
    });
    void stopCloseListener.catch(reportError);
    return () => {
      void flush().catch(() => {});
      controller.abort();
      window.document.removeEventListener("visibilitychange", saveWhenHidden);
      void stopCloseListener.then(
        (stop) => stop(),
        () => {},
      );
      viewer.current?.destroy();
      viewer.current = null;
      void task.destroy();
    };
  }, [id, document.byteSize, initial, flush]);

  const page = progress.page;
  useEffect(() => {
    function toggle(event: KeyboardEvent) {
      if (event.ctrlKey && event.altKey && event.code === "KeyI") {
        event.preventDefault();
        setDebug((value) => !value);
      }
    }
    window.addEventListener("keydown", toggle);
    return () => window.removeEventListener("keydown", toggle);
  }, []);
  useEffect(() => {
    if (!pdf || !ready) return;
    let current = true;
    const known = textPages.current.get(page);
    if (known !== undefined) {
      setScanPage(known ? undefined : page);
      return;
    }
    void pdf
      .getPage(page)
      .then((view) => view.getTextContent())
      .then(({ items }) => {
        const hasText = items.some((item) => "str" in item && item.str.trim());
        textPages.current.set(page, hasText);
        if (current) setScanPage(hasText ? undefined : page);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [pdf, ready, page]);

  const find = useCallback(() => {
    setFocused(false);
    setLeft(true);
    setTab("search");
    requestAnimationFrame(() =>
      window.document.getElementById("reader-search")?.focus(),
    );
  }, []);

  const bookmark = useCallback(() => {
    const position = viewer.current?.snapshot();
    if (!position) return;
    void libraryApi
      .addBookmark(id, position, `第 ${position.page} 页`)
      .then((list) => {
        setBookmarks(list);
        setToast(`已添加第 ${position.page} 页书签。`);
        setTab("bookmarks");
      })
      .catch((failure: unknown) => setToast(toAppError(failure).message));
  }, [id]);

  useEffect(() => {
    const viewport = container.current;
    const onKey = (event: KeyboardEvent) => {
      const modified = event.ctrlKey || event.metaKey;
      if (modified && event.key.toLowerCase() === "f") {
        event.preventDefault();
        find();
        return;
      }
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("input, select, textarea")
      )
        return;
      const current = viewer.current;
      if (!current || !ready) return;
      if (event.key === "Escape") {
        setFocused(false);
        return;
      }
      if (event.key === "F11") {
        event.preventDefault();
        setFocused((value) => !value);
        return;
      }
      if (modified && event.key.toLowerCase() === "d") {
        event.preventDefault();
        bookmark();
        return;
      }
      if (modified && ["+", "=", "-", "0"].includes(event.key)) {
        event.preventDefault();
        if (event.key === "0") current.setZoom("page-width");
        else current.zoomBy(event.key === "-" ? 1 / 1.2 : 1.2);
        return;
      }
      const step = ["ArrowLeft", "PageUp"].includes(event.key)
        ? -1
        : ["ArrowRight", "PageDown"].includes(event.key)
          ? 1
          : 0;
      if (
        step &&
        (progress.readingMode === "single" || event.key.startsWith("Arrow"))
      ) {
        event.preventDefault();
        current.goTo({
          ...emptyPosition,
          page: (current.snapshot()?.page ?? 1) + step,
        });
      }
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || !ready) return;
      event.preventDefault();
      viewer.current?.zoomBy(event.deltaY > 0 ? 1 / 1.12 : 1.12);
    };
    window.addEventListener("keydown", onKey);
    viewport?.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKey);
      viewport?.removeEventListener("wheel", onWheel);
    };
  }, [bookmark, find, progress.readingMode, ready]);

  return (
    <main className="reader-shell" aria-label="PDF 阅读器">
      <div className="reader-titlebar">
        <h1 title={document.title}>{document.title}</h1>
        {!formal && (
          <a className="scan-notice" href={`#translation/${id}`}>
            原文预览 · 查看翻译任务
          </a>
        )}
        {scanPage === page && (
          <p className="scan-notice">
            本页无文本层，扫描内容暂不支持查词和翻译。
          </p>
        )}
        {toast && (
          <p role="status" className="reader-toast">
            {toast}
          </p>
        )}
      </div>
      <ReaderToolbar
        progress={progress}
        count={document.pageCount}
        ready={ready}
        left={!focused && left}
        right={!focused && right}
        focused={focused}
        back={() =>
          void flush().then(
            () => {
              window.location.hash = "#library";
            },
            (failure: unknown) => {
              setError(toAppError(failure).message);
            },
          )
        }
        goTo={(number) => {
          if (Number.isInteger(number) && number > 0)
            viewer.current?.goTo({ ...emptyPosition, page: number });
        }}
        zoom={(mode, factor) => viewer.current?.setZoom(mode, factor)}
        mode={(mode) => viewer.current?.setMode(mode)}
        rotate={() => viewer.current?.rotate()}
        bookmark={bookmark}
        find={find}
        dictionary={() => setDictionary(true)}
        toggleLeft={() => {
          setFocused(false);
          setLeft((value) => focused || !value);
        }}
        toggleRight={() => {
          setFocused(false);
          setRight((value) => focused || !value);
        }}
        focus={() => setFocused((value) => !value)}
      />
      <div className="reader-workspace">
        {left && !focused && (
          <ReaderSidebar
            document={document}
            pdf={pdf}
            tab={tab}
            setTab={setTab}
            page={page}
            outline={outline}
            bookmarks={bookmarks}
            search={search}
            matches={matches}
            onSearch={(query) => {
              setSearch(query);
              setMatches(emptyMatches);
              viewer.current?.find(query.trim());
            }}
            onFind={(previous) =>
              viewer.current?.find(search.trim(), true, previous)
            }
            onJump={(position) => viewer.current?.goTo(position)}
            onOutline={(destination) =>
              void viewer.current
                ?.outline(destination)
                .catch(() => setToast("无法定位此目录项。"))
            }
            onAddBookmark={bookmark}
            onDeleteBookmark={(bookmarkId) =>
              void libraryApi
                .deleteBookmark(id, bookmarkId)
                .then(setBookmarks, (failure: unknown) =>
                  setToast(toAppError(failure).message),
                )
            }
          />
        )}
        <section className="reader-canvas" aria-label="PDF 页面">
          <div
            ref={container}
            className="pdf-scroll"
            tabIndex={0}
            aria-label="阅读区域"
          >
            <div ref={element} className="pdfViewer" />
          </div>
          {debug && ready && (
            <DebugPanel
              id={id}
              page={page}
              viewer={viewer}
              scroll={container}
              scale={progress.scale}
              rotation={progress.rotation}
            />
          )}
          {ready && (
            <DictionaryLayer
              key={
                progress.scale +
                ":" +
                progress.rotation +
                ":" +
                progress.readingMode
              }
              id={id}
              page={page}
              viewer={viewer}
              scroll={container}
              clickEnabled={!debug}
              contextEnabled={formal}
              manual={dictionary}
              onManualClose={closeDictionary}
            />
          )}
          {error ? (
            <p className="reader-overlay text-error" role="alert">
              {error}
            </p>
          ) : !ready ? (
            <p className="reader-overlay" role="status">
              正在加载页面…
            </p>
          ) : null}
        </section>
        {right && !focused && (
          <aside className="reader-assistant" aria-label="学习助手">
            <div>
              <h2>学习助手</h2>
              <button
                className="icon-button"
                aria-label="关闭学习助手"
                onClick={() => setRight(false)}
              >
                <X size={18} />
              </button>
            </div>
            <p>学习辅助功能将在后续阶段开放。</p>
          </aside>
        )}
      </div>
    </main>
  );
}
