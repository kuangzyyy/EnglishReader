import { BookOpen } from "lucide-react";
import { useSyncExternalStore } from "react";
import { LibraryPage } from "../features/library/LibraryPage";
import { ReaderPage } from "../features/reader/ReaderPage";
import { SettingsPage } from "../features/settings/SettingsPage";
import { VocabularyPage } from "../features/vocabulary/VocabularyPage";
import { pageFromHash, pageIds, pages } from "./navigation";

const views = {
  library: LibraryPage,
  reader: ReaderPage,
  vocabulary: VocabularyPage,
  settings: SettingsPage,
};

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

export function App() {
  const page = useSyncExternalStore(subscribe, () =>
    pageFromHash(window.location.hash),
  );
  const View = views[page];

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
        <View />
      </main>
    </div>
  );
}
