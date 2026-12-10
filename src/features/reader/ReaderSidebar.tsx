import { Trash2 } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type {
  Bookmark,
  LibraryDocument,
  ReadingPosition,
} from "../../shared/library-api";
import { Thumbnail } from "../pdf/Thumbnail";
import type { OutlineNode } from "./viewer";

export type SideTab = "outline" | "thumbnails" | "bookmarks" | "search";

const headings: Record<SideTab, string> = {
  outline: "目录",
  thumbnails: "缩略图",
  bookmarks: "书签",
  search: "搜索",
};

function OutlineList({
  items,
  open,
}: {
  items: OutlineNode[];
  open: (destination: NonNullable<OutlineNode["dest"]>) => void;
}) {
  return (
    <ul className="outline-items">
      {items.map((item, index) => (
        <li key={index}>
          {item.dest ? (
            <button
              className="side-item"
              onClick={() => item.dest && open(item.dest)}
            >
              {item.title}
            </button>
          ) : (
            <span className="side-item">{item.title}</span>
          )}
          {item.items.length > 0 && (
            <OutlineList items={item.items} open={open} />
          )}
        </li>
      ))}
    </ul>
  );
}

interface SidebarProps {
  document: LibraryDocument;
  pdf: PDFDocumentProxy | null;
  tab: SideTab;
  setTab: (tab: SideTab) => void;
  page: number;
  outline: OutlineNode[];
  bookmarks: Bookmark[];
  search: string;
  matches: {
    current: number;
    total: number;
    pages: { page: number; count: number }[];
  };
  onSearch: (value: string) => void;
  onFind: (previous: boolean) => void;
  onJump: (position: ReadingPosition) => void;
  onOutline: (destination: NonNullable<OutlineNode["dest"]>) => void;
  onAddBookmark: () => void;
  onDeleteBookmark: (id: number) => void;
}

export function ReaderSidebar(props: SidebarProps) {
  const { tab, setTab, outline, search, matches, bookmarks, document, pdf } =
    props;
  return (
    <aside className="reader-sidebar" aria-label="阅读导航">
      <div className="reader-tabs" role="group" aria-label="导航面板">
        {(Object.keys(headings) as SideTab[]).map((name) => (
          <button
            key={name}
            aria-pressed={tab === name}
            onClick={() => setTab(name)}
          >
            {headings[name]}
          </button>
        ))}
      </div>
      <div className={`reader-side-content side-${tab}`}>
        {tab === "outline" &&
          (outline.length ? (
            <OutlineList items={outline} open={props.onOutline} />
          ) : (
            <p className="side-empty">此文档没有内置目录。</p>
          ))}
        {tab === "thumbnails" &&
          pdf &&
          Array.from({ length: document.pageCount }, (_, index) => {
            const page = index + 1;
            return (
              <button
                className="page-tile"
                aria-label={`跳到第 ${page} 页`}
                aria-current={page === props.page ? "page" : undefined}
                key={page}
                onClick={() => props.onJump({ page, pdfX: null, pdfY: null })}
              >
                <Thumbnail
                  id={document.id}
                  page={page}
                  bytes={document.byteSize}
                  pdf={pdf}
                />
                <span>{page}</span>
              </button>
            );
          })}
        {tab === "bookmarks" && (
          <>
            <button className="button side-add" onClick={props.onAddBookmark}>
              添加当前页书签
            </button>
            {bookmarks.length === 0 && <p className="side-empty">暂无书签。</p>}
            <ul>
              {bookmarks.map((bookmark) => (
                <li className="bookmark-row" key={bookmark.id}>
                  <button
                    className="side-item"
                    onClick={() => props.onJump(bookmark)}
                  >
                    {bookmark.label}
                  </button>
                  <button
                    className="icon-button"
                    aria-label={`删除书签 ${bookmark.label}`}
                    onClick={() => props.onDeleteBookmark(bookmark.id)}
                  >
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {tab === "search" && (
          <form
            className="reader-search"
            onSubmit={(event) => {
              event.preventDefault();
              props.onFind(false);
            }}
          >
            <input
              id="reader-search"
              className="field"
              aria-label="搜索 PDF 文本"
              placeholder="搜索 PDF 文本"
              value={search}
              onChange={(event) => props.onSearch(event.target.value)}
            />
            <div className="search-navigation">
              <button
                className="button"
                type="button"
                disabled={!search.trim()}
                onClick={() => props.onFind(true)}
              >
                上一处
              </button>
              <button className="button" disabled={!search.trim()}>
                下一处
              </button>
            </div>
            {search.trim() && (
              <p role="status" className="match-count">
                {matches.total > 0
                  ? `${matches.current} / ${matches.total} 处匹配`
                  : "暂无匹配"}
              </p>
            )}
            <ul>
              {matches.pages.map(({ page, count }) => (
                <li key={page}>
                  <button
                    className="side-item"
                    type="button"
                    onClick={() =>
                      props.onJump({ page, pdfX: null, pdfY: null })
                    }
                  >
                    第 {page} 页 · {count} 处
                  </button>
                </li>
              ))}
            </ul>
          </form>
        )}
      </div>
    </aside>
  );
}
