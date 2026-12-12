import { Download, Printer } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toAppError } from "../../shared/ipc";
import { vocabulary } from "./api";
import type { Sheet } from "./api";

function printable(text: string | undefined) {
  // Private-use characters have no shared glyph across Windows font installations.
  return text?.replace(
    /\p{Co}/gu,
    (char) => `[U+${char.codePointAt(0)!.toString(16).toUpperCase()}]`,
  );
}

export function PrintPreview() {
  const [sheet, setSheet] = useState<Sheet>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(0);
  const [progress, setProgress] = useState<number>();
  const paper = useRef<HTMLElement>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    let current = true;
    void vocabulary.sheet().then(
      (data) => {
        if (current) setSheet(data);
      },
      (failure: unknown) => {
        if (current) setError(toAppError(failure).message);
      },
    );
    return () => {
      current = false;
    };
  }, []);

  async function render(loaded: Sheet) {
    flushSync(() => setSheet(loaded));
    if (paper.current) paper.current.scrollIntoView({ block: "start" });
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  }

  function go(part: number) {
    setBusy(true);
    setError("");
    void vocabulary
      .sheet(part)
      .then(
        async (loaded) => {
          await render(loaded);
          setSelected(part);
        },
        (failure: unknown) => setError(toAppError(failure).message),
      )
      .finally(() => setBusy(false));
  }

  function print(action: "pdf" | "preview" | "system") {
    if (!sheet) return;
    const original = sheet;
    setError("");
    setNotice("");
    setBusy(true);
    cancelled.current = false;
    void (async () => {
      try {
        if (action === "pdf") {
          if (!(await vocabulary.print("begin_pdf"))) return;
          for (let part = 0; part < original.parts; part++) {
            setProgress(part);
            if (cancelled.current) break;
            await render(await vocabulary.sheet(part));
            if (cancelled.current) break;
            await vocabulary.print("part_pdf", part);
          }
          setProgress(undefined);
          if (cancelled.current) setNotice("已取消导出。");
          else {
            await vocabulary.print("finish_pdf");
            setNotice("PDF 已保存。");
          }
        } else {
          if (original.parts > 1) await render(await vocabulary.sheet(0, true));
          await vocabulary.print(action);
        }
      } catch (failure) {
        setError(toAppError(failure).message);
      } finally {
        if (action === "pdf")
          await vocabulary.print("abort_pdf").catch(() => {});
        setProgress(undefined);
        setSheet(original);
        setBusy(false);
      }
    })();
  }

  return (
    <main className="vocabulary-print">
      <header className="print-tools">
        <button
          type="button"
          className="button"
          disabled={!sheet || busy}
          onClick={() => print("preview")}
        >
          <Printer size={16} aria-hidden /> 打印预览
        </button>
        <button
          type="button"
          className="button"
          disabled={!sheet || busy}
          onClick={() => print("system")}
        >
          Windows 打印
        </button>
        <button
          type="button"
          className="button button-primary"
          disabled={!sheet || busy}
          onClick={() => print("pdf")}
        >
          <Download size={16} aria-hidden /> 另存为 PDF
        </button>
        {sheet && sheet.parts > 1 && (
          <nav className="flex items-center gap-2" aria-label="预览分段">
            <button
              className="button"
              type="button"
              disabled={busy || selected === 0}
              onClick={() => go(selected - 1)}
            >
              上一段
            </button>
            <span>
              第 {selected + 1} / {sheet.parts} 段
            </span>
            <button
              className="button"
              type="button"
              disabled={busy || selected + 1 === sheet.parts}
              onClick={() => go(selected + 1)}
            >
              下一段
            </button>
          </nav>
        )}
        {busy && (
          <p role="status">
            {sheet && progress !== undefined
              ? `正在生成第 ${progress + 1} / ${sheet.parts} 段…`
              : "正在准备打印内容…"}
          </p>
        )}
        {progress !== undefined && (
          <button
            className="button"
            type="button"
            onClick={() => {
              cancelled.current = true;
            }}
          >
            取消导出
          </button>
        )}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
      </header>
      {!sheet && !error && <p role="status">正在排版生词表…</p>}
      {sheet && (
        <article ref={paper} className="print-paper" aria-label="A4 生词表">
          <h1>生词表</h1>
          <p>共 {sheet.count.toLocaleString("zh-CN")} 个单词</p>
          <div className="print-table" role="table" aria-label="单词和释义">
            <div className="print-grid print-heading" role="row">
              <strong role="columnheader">英文单词</strong>
              <strong role="columnheader">中文释义</strong>
            </div>
            {sheet.rows.map(
              ([word, pos, gb, us, meaning, sources, date], index) => (
                <div className="print-grid" role="row" key={index}>
                  <div role="cell">
                    <strong lang="en">{printable(word)}</strong>
                    <div>{printable(pos)}</div>
                    <div>英式 {printable(gb)}</div>
                    <div>美式 {printable(us)}</div>
                    {date && <div>{date}</div>}
                  </div>
                  <div role="cell">
                    <div>{printable(meaning)}</div>
                    {sources && (
                      <div className="print-attributions">
                        {printable(sources)}
                      </div>
                    )}
                  </div>
                </div>
              ),
            )}
          </div>
          {sheet.notices.length > 0 && (
            <section className="print-notices" aria-label="词典授权说明">
              <h2>词典授权说明</h2>
              {sheet.notices.map((note, index) => (
                <p key={index}>{note}</p>
              ))}
            </section>
          )}
        </article>
      )}
    </main>
  );
}
