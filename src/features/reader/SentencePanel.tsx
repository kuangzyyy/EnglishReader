import { ChevronLeft, ChevronRight, LocateFixed, X } from "lucide-react";
import { useState } from "react";
import { kindLabels } from "./reading-translation";
import type { Description, SentenceTranslation } from "./reading-translation";

export interface SentenceSelection {
  item: Description;
  detail?: SentenceTranslation;
  previous?: string;
  next?: string;
  error?: string;
}

export function SentencePanel({
  selection,
  close,
  locate,
  navigate,
  recovery,
  quote,
}: {
  selection: SentenceSelection | undefined;
  close: () => void;
  locate: () => void;
  navigate: (id: string) => void;
  recovery: string;
  quote: () => void;
}) {
  const [notice, setNotice] = useState("");
  const item = selection?.item;
  const english = item?.original.trim() || item?.text || "";
  const translation = selection?.detail?.translation;
  function copy(text: string) {
    void navigator.clipboard.writeText(text).then(
      () => setNotice("已复制。"),
      () => setNotice("无法写入剪贴板，请选择文字后复制。"),
    );
  }
  return (
    <aside className="reading-pane sentence-panel" aria-label="句子翻译">
      <header className="reading-pane-heading">
        <h2>句子翻译</h2>
        <button
          className="icon-button"
          type="button"
          aria-label="关闭句子翻译"
          onClick={close}
        >
          <X size={18} />
        </button>
      </header>
      <div className="sentence-content" aria-live="polite">
        {!item && (
          <p className="text-muted">
            双击 PDF 中的单词，查看完整句子和本地译文。
          </p>
        )}
        {item && (
          <>
            <p className="sentence-location">
              {item.pageFrom === item.pageTo
                ? `第 ${item.pageFrom} 页`
                : `第 ${item.pageFrom}–${item.pageTo} 页`}{" "}
              · {kindLabels[item.kind]}
            </p>
            {selection.detail?.chapter && (
              <p className="sentence-location">{selection.detail.chapter}</p>
            )}
            <div className="sentence-nav">
              <button
                className="button"
                type="button"
                onClick={() =>
                  selection.previous && navigate(selection.previous)
                }
                disabled={!selection.previous}
              >
                <ChevronLeft size={16} />
                上一句
              </button>
              <button
                className="button"
                type="button"
                onClick={() => selection.next && navigate(selection.next)}
                disabled={!selection.next}
              >
                下一句
                <ChevronRight size={16} />
              </button>
              <button className="button" type="button" onClick={locate}>
                <LocateFixed size={16} />
                定位原文
              </button>
              <button className="button" type="button" onClick={quote}>
                向 AI 提问
              </button>
            </div>
            <section>
              <h3>英文原句</h3>
              <p lang="en" data-original-sentence={item.id}>
                {english}
              </p>
            </section>
            <section>
              <h3>简体中文译文</h3>
              {translation ? (
                <>
                  <p data-sentence-translation={item.id}>{translation}</p>
                  <small>来源为本地翻译缓存</small>
                </>
              ) : selection.error || selection.detail ? (
                <>
                  <p role="status">
                    {selection.error ??
                      "该句的本地译文不可用，可能是保留原文的内容或译文缓存缺失。"}
                  </p>
                  <a className="button" href={recovery}>
                    查看翻译任务
                  </a>
                </>
              ) : (
                <p role="status">正在读取本地译文…</p>
              )}
            </section>
            <div className="sentence-actions">
              <button
                className="button"
                type="button"
                onClick={() => copy(english)}
              >
                复制英文
              </button>
              <button
                className="button"
                type="button"
                disabled={!translation}
                onClick={() => translation && copy(translation)}
              >
                复制中文
              </button>
              <button
                className="button"
                type="button"
                disabled={!translation}
                onClick={() =>
                  translation && copy(`${english}\n\n${translation}`)
                }
              >
                复制中英文
              </button>
            </div>
            {notice && <small role="status">{notice}</small>}
          </>
        )}
      </div>
    </aside>
  );
}
