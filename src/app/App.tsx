import { BookOpen } from "lucide-react";
import { lazy, Suspense, useEffect, useSyncExternalStore } from "react";
import { EmptyState } from "../components/EmptyState";
import { LibraryPage } from "../features/library/LibraryPage";
import { useLibrary } from "../features/library/useLibrary";
import { scheduleAnalysis } from "../features/analysis/queue";
import { SettingsPage } from "../features/settings/SettingsPage";
import { VocabularyPage } from "../features/vocabulary/VocabularyPage";
import { scheduleJobs, useJobs } from "../features/translation/api";
import { TranslationGate } from "../features/translation/TranslationGate";
import { documentRoute, pageFromHash, pageIds, pages } from "./navigation";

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
  settings: SettingsPage,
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
  useEffect(scheduleAnalysis, []);
  useEffect(scheduleJobs, []);
  useEffect(() => {
    if (page === "library") void refresh();
  }, [page, refresh]);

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
        />
      </Suspense>
    );
  }
  const View = page === "library" ? null : views[page];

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
        {View ? <View /> : <LibraryPage state={library} />}
      </main>
    </div>
  );
}
