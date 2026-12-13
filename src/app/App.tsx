import { BookOpen } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { EmptyState } from "../components/EmptyState";
import { LibraryPage } from "../features/library/LibraryPage";
import { useLibrary } from "../features/library/useLibrary";
import { scheduleAnalysis } from "../features/analysis/queue";
import { SettingsPage } from "../features/settings/SettingsPage";
import { VocabularyPage } from "../features/vocabulary/VocabularyPage";
import {
  refreshJobs,
  scheduleJobs,
  useJobs,
} from "../features/translation/api";
import { TranslationGate } from "../features/translation/TranslationGate";
import { documentRoute, pageFromHash, pageIds, pages } from "./navigation";
import {
  fullscreen,
  loadDemo,
  usePreferences,
} from "../features/settings/preferences";
import type { Demo } from "../features/settings/preferences";
import { Spotlight } from "../features/settings/Spotlight";
import { toAppError } from "../shared/ipc";

const DocumentReader = lazy(() =>
  import("../features/reader/ReaderPage").then((module) => ({
    default: module.DocumentReader,
  })),
);
function ReaderPage() {
  return (
    <EmptyState
      icon={BookOpen}
      title="请选择要阅读的文档"
      detail="从本地书架打开 PDF。"
    />
  );
}

const views = {
  reader: ReaderPage,
  vocabulary: VocabularyPage,
};

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

export function App() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const page = pageFromHash(hash);
  const route = documentRoute(hash);
  const library = useLibrary();
  const { jobs, error } = useJobs();
  const { refresh } = library;
  const { pick } = library;
  const { prefs, save, error: preferenceError } = usePreferences();
  const [demo, setDemo] = useState<Demo>();
  const [demoError, setDemoError] = useState("");
  const [replay, setReplay] = useState(0);
  const fullscreenActive = useRef(false);
  const fullscreenQueue = useRef(Promise.resolve());
  const initialized = Boolean(prefs);
  useEffect(scheduleAnalysis, []);
  useEffect(scheduleJobs, []);
  useEffect(() => {
    if (page === "library") void refresh();
  }, [page, refresh]);

  useEffect(() => {
    if (!initialized) return;
    let active = true;
    let timer: number | undefined;
    async function prepare(first: boolean) {
      try {
        const state = await loadDemo(first && replay > 0);
        if (!active) return;
        setDemo(state);
        setDemoError("");
        if (first) {
          await refresh();
          scheduleAnalysis();
        }
        if (state.ready) await refreshJobs();
        else if (state.id && active)
          timer = window.setTimeout(() => void prepare(false), 500);
      } catch (failure) {
        if (active) setDemoError(toAppError(failure).message);
      }
    }
    void prepare(true);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [initialized, refresh, replay]);

  const advance = useCallback(
    (step: number) => {
      if (step > 0 && (step < 3 || step === 14)) location.hash = "#library";
      if (step === 12) location.hash = "#vocabulary";
      if (
        step >= 3 &&
        step <= 10 &&
        demo?.ready &&
        !location.hash.startsWith("#reader/")
      ) {
        location.hash = `#reader/${demo.id}`;
      }
      void save({ tour: step });
    },
    [demo?.id, demo?.ready, save],
  );

  useEffect(() => {
    if (prefs?.tour === 12 && !location.hash) location.hash = "#vocabulary";
    if (
      prefs &&
      prefs.tour >= 3 &&
      prefs.tour <= 10 &&
      demo?.ready &&
      !location.hash.startsWith("#reader/")
    )
      location.hash = `#reader/${demo.id}`;
  }, [demo?.id, demo?.ready, prefs]);

  useEffect(() => {
    if (!isTauri()) return;
    function onKey(event: KeyboardEvent) {
      if (prefs?.tour) return;
      if (
        event.key === "F11" ||
        (event.key === "Escape" &&
          fullscreenActive.current &&
          !event.defaultPrevented)
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat) return;
        const requested = event.key === "F11" && !fullscreenActive.current;
        fullscreenActive.current = requested;
        fullscreenQueue.current = fullscreenQueue.current
          .then(() => fullscreen(requested))
          .catch(() => {
            if (fullscreenActive.current === requested)
              fullscreenActive.current = !requested;
          });
      } else if (
        event.ctrlKey &&
        !event.altKey &&
        event.key.toLowerCase() === "o" &&
        !(
          event.target instanceof HTMLElement &&
          event.target.closest("input, textarea, [contenteditable]")
        )
      ) {
        event.preventDefault();
        location.hash = "#library";
        void pick();
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pick, prefs?.tour]);

  function content() {
    if (route) {
      const job = jobs?.find((entry) => entry.document === route.id);
      if (
        route.mode !== "preview" &&
        (route.mode === "translation" || !job?.readable)
      ) {
        if (!jobs && !error)
          return (
            <p className="reader-opening" role="status">
              正在读取翻译状态…
            </p>
          );
        const title = library.documents.find(
          (entry) => entry.id === route.id,
        )?.title;
        return (
          <TranslationGate
            key={route.id}
            id={route.id}
            {...(job && { job })}
            {...(title && { title })}
            {...(error && { error })}
          />
        );
      }
      return (
        <Suspense
          fallback={
            <p className="reader-opening" role="status">
              正在打开文档…
            </p>
          }
        >
          <DocumentReader
            key={`${route.mode}/${route.id}`}
            id={route.id}
            formal={route.mode === "reader"}
            tourStep={route.id === demo?.id ? (prefs?.tour ?? 0) : 0}
            demoTranslation={
              route.id === demo?.id && job?.model === "随软件提供的演示译文"
            }
          />
        </Suspense>
      );
    }
    const View = page === "library" || page === "settings" ? null : views[page];

    return (
      <div className="app-shell">
        <aside className="sidebar">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              <BookOpen size={22} strokeWidth={1.8} />
            </span>
            <span>EnglishReader</span>
          </div>
          <nav aria-label="主导航" className="main-navigation">
            {pageIds.map((id) => {
              const { icon: Icon, label } = pages[id];
              return (
                <a
                  aria-current={page === id ? "page" : undefined}
                  className="navigation-link"
                  href={`#${id}`}
                  key={id}
                >
                  <Icon aria-hidden="true" size={19} strokeWidth={1.75} />
                  {label}
                </a>
              );
            })}
          </nav>
        </aside>
        <main aria-labelledby="page-title" className="main-content">
          <header className="mb-7 border-b border-line pb-6">
            <h1 id="page-title">{pages[page].label}</h1>
          </header>
          {page === "settings" ? (
            <SettingsPage
              theme={prefs?.theme ?? "system"}
              setTheme={(theme) => void save({ theme })}
              replay={() => {
                advance(1);
                setReplay((value) => value + 1);
              }}
              preferenceError={preferenceError}
            />
          ) : View ? (
            <View />
          ) : (
            <LibraryPage state={library} />
          )}
        </main>
      </div>
    );
  }
  return (
    <>
      {content()}
      <Spotlight
        step={prefs?.tour ?? 0}
        demo={demo}
        error={demoError}
        advance={advance}
      />
    </>
  );
}
