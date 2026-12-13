import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { toAppError } from "../../shared/ipc";
import { libraryApi } from "../../shared/library-api";
import type {
  Progress,
  ReaderPreferences,
  ReadingDocument,
  ReadingPosition,
} from "../../shared/library-api";
import { loadPdf } from "../pdf/document";
import { pdfErrorMessage } from "../pdf/errors";
import { ReaderSidebar } from "./ReaderSidebar";
import type { SideTab } from "./ReaderSidebar";
import { ReaderToolbar } from "./ReaderToolbar";
import { createViewer } from "./viewer";
import { DebugPanel } from "../analysis/DebugPanel";
import { usePageHit } from "../analysis/usePageHit";
import { DictionaryLayer } from "../dictionary/DictionaryLayer";
import { QuoteSelection } from "../companion/QuoteSelection";
import { fromDescription, sentenceContext } from "../companion/citations";
import { useCompanion } from "../companion/useCompanion";
import type { Citation } from "../companion/api";
import type { FindState, OutlineNode, Viewer } from "./viewer";
import { BilingualPane } from "./BilingualPane";
import { ReadingDivider } from "./ReadingOverlays";
import { TextUnderlines } from "./TextUnderlines";
import { SentencePanel } from "./SentencePanel";
import { useReadingTranslation } from "./useReadingTranslation";
import { readerTranslation } from "./reading-translation";
import type { Description } from "./reading-translation";
import type { ScreenPoint } from "./coordinates";
import "pdfjs-dist/web/pdf_viewer.css";

const CompanionPanel = lazy(() =>
  import("../companion/CompanionPanel").then((module) => ({
    default: module.CompanionPanel,
  })),
);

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

function enqueueSave(id: number, save: () => Promise<void>) {
  const queued = (saveOperations.get(id) ?? Promise.resolve())
    .catch(() => {})
    .then(save);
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
  tourStep,
  demoTranslation,
}: {
  id: number;
  formal: boolean;
  tourStep: number;
  demoTranslation: boolean;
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
    <DocumentSession
      record={record}
      formal={formal}
      tourStep={tourStep}
      demoTranslation={demoTranslation}
    />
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
  tourStep,
  demoTranslation,
}: {
  record: ReadingDocument;
  formal: boolean;
  tourStep: number;
  demoTranslation: boolean;
}) {
  const { document, progress: initial } = record;
  const id = document.id;
  const container = useRef<HTMLDivElement>(null);
  const element = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer>(null);
  const pending = useRef<Progress | undefined>(undefined);
  const pendingPreferences = useRef<ReaderPreferences | undefined>(undefined);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const textPages = useRef(new Map<number, boolean>());

  const [progress, setProgress] = useState(initial ?? initialProgress);
  const [bookmarks, setBookmarks] = useState(record.bookmarks);
  const [outline, setOutline] = useState<OutlineNode[]>([]);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [tab, setTab] = useState<SideTab>("outline");
  const [preferences, setPreferences] = useState(record.preferences);
  const latestPreferences = useRef(record.preferences);
  const [focused, setFocused] = useState(false);
  const [ready, setReady] = useState(false);
  const [debug, setDebug] = useState(false);
  const [dictionary, setDictionary] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatFocus, setChatFocus] = useState(0);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [scanPage, setScanPage] = useState<number>();
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState(emptyMatches);
  const closeDictionary = useCallback(() => setDictionary(false), []);
  const closeChat = useCallback(() => setChatOpen(false), []);
  const chat = useCompanion(id, chatOpen);
  const hitForCitation = usePageHit(
    id,
    progress.page,
    viewer,
    ready && chatOpen,
  );

  const flush = useCallback(() => {
    clearTimeout(saveTimer.current);
    const saved = pending.current;
    const layout = pendingPreferences.current;
    pending.current = undefined;
    pendingPreferences.current = undefined;
    if (saved || layout)
      return enqueueSave(id, async () => {
        if (saved) await libraryApi.saveProgress(id, saved);
        if (layout) await libraryApi.savePreferences(id, layout);
      });
    return saveOperations.get(id) ?? Promise.resolve();
  }, [id]);
  const updatePreferences = useCallback(
    (change: Partial<ReaderPreferences>) => {
      const next = { ...latestPreferences.current, ...change };
      latestPreferences.current = next;
      pendingPreferences.current = next;
      setPreferences(next);
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(
        () =>
          void flush().catch((failure: unknown) =>
            setToast(toAppError(failure).message),
          ),
        220,
      );
    },
    [flush],
  );
  const reading = useReadingTranslation({
    id,
    initialPage: initial?.page ?? 1,
    ready,
    formal,
    viewer,
    scroll: container,
    preferences,
    update: updatePreferences,
    notify: setToast,
    onOriginalSentence: closeChat,
  });
  const { close: closeTranslation, takePdf } = reading;
  useEffect(() => {
    if (tourStep >= 3 && tourStep <= 5 && preferences.mode !== "original")
      updatePreferences({ mode: "original" });
  }, [preferences.mode, tourStep, updatePreferences]);

  function openChat() {
    setFocused(false);
    setChatOpen(true);
    setChatFocus((value) => value + 1);
  }

  async function contextOf(sentence: Description, text: string) {
    const detail = formal
      ? await readerTranslation.sentence(id, sentence.id).catch(() => undefined)
      : undefined;
    return sentenceContext(sentence, detail, text);
  }

  function quoteSentence() {
    const selection = reading.selection;
    if (!selection) return;
    openChat();
    const item = fromDescription(selection.item, document.title);
    chat.add(
      { ...item, translation: selection.detail?.translation ?? null },
      selection.detail ? undefined : contextOf(selection.item, item.text),
    );
  }

  function quoteWord(word: Description, sentence: Description | null) {
    openChat();
    const item = fromDescription(word, document.title);
    chat.add(item, sentence ? contextOf(sentence, item.text) : undefined);
  }

  function quoteSelection(citation: Citation, point: ScreenPoint) {
    const start = citation.text
      .normalize("NFKC")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 12);
    const enrichment = hitForCitation(point).then((hit) =>
      hit?.sentence && hit.sentence.text.normalize("NFKC").includes(start)
        ? contextOf(hit.sentence, citation.text)
        : {},
    );
    chat.add(citation, enrichment);
    openChat();
  }

  function findCitation(citation: Citation) {
    takePdf();
    void viewer.current
      ?.locate({
        page: citation.pageFrom,
        pdfX: citation.pdfX,
        pdfY: citation.pdfY,
      })
      .catch(() => setToast("无法定位此引用。"));
  }

  const chatTabs = (tabName: string) => (
    <div className="reader-pane-tabs" role="tablist" aria-label="右侧阅读区">
      <button
        type="button"
        role="tab"
        aria-selected={!chatOpen}
        onClick={closeChat}
      >
        {tabName}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={chatOpen}
        onClick={openChat}
      >
        AI 伴读
      </button>
    </div>
  );

  function jump(position: ReadingPosition) {
    takePdf();
    const target = {
      ...position,
      page: Math.max(1, Math.min(document.pageCount, position.page)),
    };
    viewer.current?.goTo(target);
    reading.followPdf(target);
  }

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
    updatePreferences({ navigation: true });
    setTab("search");
    requestAnimationFrame(() =>
      window.document.getElementById("reader-search")?.focus(),
    );
  }, [updatePreferences]);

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
      if (event.defaultPrevented) return;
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
        if (chatOpen) {
          closeChat();
          return;
        }
        closeTranslation();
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
        takePdf();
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
        !(
          event.target instanceof HTMLElement &&
          event.target.closest(".parallel-scroll, .chat-panel")
        ) &&
        (progress.readingMode === "single" || event.key.startsWith("Arrow"))
      ) {
        event.preventDefault();
        takePdf();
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
  }, [
    bookmark,
    chatOpen,
    closeChat,
    closeTranslation,
    find,
    progress.readingMode,
    ready,
    takePdf,
  ]);

  return (
    <main className="reader-shell" aria-label="PDF 阅读器">
      <div className="reader-titlebar">
        <h1 title={document.title}>{document.title}</h1>
        {formal && demoTranslation && (
          <small className="shrink-0 text-muted">随软件提供的演示译文</small>
        )}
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
        left={!focused && preferences.navigation}
        right={!focused && reading.showPanel}
        presentation={formal ? preferences.mode : undefined}
        present={(value) => {
          setFocused(false);
          reading.mode(value);
        }}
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
            jump({ ...emptyPosition, page: number });
        }}
        zoom={(mode, factor) => {
          takePdf();
          viewer.current?.setZoom(mode, factor);
        }}
        mode={(mode) => {
          takePdf();
          viewer.current?.setMode(mode);
        }}
        rotate={() => {
          takePdf();
          viewer.current?.rotate();
        }}
        bookmark={bookmark}
        find={find}
        dictionary={() => setDictionary(true)}
        toggleLeft={() => {
          setFocused(false);
          updatePreferences({ navigation: focused || !preferences.navigation });
        }}
        toggleRight={() => {
          setFocused(false);
          closeChat();
          if (!chatOpen || !reading.showPanel) reading.toggle();
        }}
        chatting={chatOpen && !focused}
        companion={() => {
          if (chatOpen && !focused) closeChat();
          else openChat();
        }}
        focus={() => setFocused((value) => !value)}
      />
      <div
        className="reader-workspace"
        style={
          {
            "--reading-pane-width": `${preferences.width}px`,
          } as React.CSSProperties
        }
      >
        {preferences.navigation && !focused && (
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
              takePdf();
              setSearch(query);
              setMatches(emptyMatches);
              viewer.current?.find(query.trim());
            }}
            onFind={(previous) => {
              takePdf();
              viewer.current?.find(search.trim(), true, previous);
            }}
            onJump={jump}
            onOutline={(destination) => {
              takePdf();
              void viewer.current
                ?.outline(destination)
                .then(() => {
                  const target = viewer.current?.snapshot();
                  if (target) reading.followPdf(target);
                })
                .catch(() => setToast("无法定位此目录项。"));
            }}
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
          {reading.underlines?.length ? (
            <TextUnderlines
              mark="sentence"
              regions={reading.underlines}
              scroll={container}
              viewer={viewer}
            />
          ) : null}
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
              manual={dictionary}
              onManualClose={closeDictionary}
              onWordSentence={reading.word}
              onEmpty={reading.miss}
              onQuote={quoteWord}
            />
          )}
          {ready && (
            <QuoteSelection
              root={container}
              viewer={viewer}
              title={document.title}
              onQuote={quoteSelection}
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
        {!focused && (reading.bilingual || reading.showPanel || chatOpen) && (
          <ReadingDivider
            width={preferences.width}
            resize={(width) =>
              updatePreferences({ width: Math.min(1000, Math.max(270, width)) })
            }
          />
        )}
        {!focused && reading.bilingual && !chatOpen && (
          <BilingualPane
            documentId={id}
            pages={document.pageCount}
            focus={reading.focus}
            selected={reading.selected}
            font={preferences.fontSize}
            synchronized={preferences.synchronized}
            setFont={(fontSize) => updatePreferences({ fontSize })}
            toggleSync={reading.toggleSync}
            position={reading.position}
            pick={reading.pick}
            report={reading.report}
            intent={reading.takeRight}
            recovery={`#translation/${id}`}
            tabs={chatTabs("中文译文")}
            quote={reading.selection ? quoteSentence : undefined}
          />
        )}
        {!focused && reading.showPanel && !chatOpen && (
          <SentencePanel
            key={reading.selection?.item.id ?? "empty"}
            selection={reading.selection}
            close={reading.close}
            locate={reading.locate}
            navigate={reading.navigate}
            recovery={`#translation/${id}`}
            quote={quoteSentence}
          />
        )}
        {!focused && chatOpen && (
          <Suspense
            fallback={
              <aside className="reading-pane p-4" role="status">
                正在打开 AI 伴读…
              </aside>
            }
          >
            <CompanionPanel
              chat={chat}
              close={closeChat}
              locate={findCitation}
              focus={chatFocus}
              tabs={
                reading.bilingual
                  ? chatTabs("中文译文")
                  : reading.showPanel
                    ? chatTabs("句子翻译")
                    : undefined
              }
            />
          </Suspense>
        )}
      </div>
    </main>
  );
}
