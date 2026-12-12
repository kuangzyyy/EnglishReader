import { Download, Printer } from "lucide-react";
import { useEffect, useState } from "react";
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

  function print(action: "pdf" | "preview" | "system") {
    setError("");
    setNotice("");
    setBusy(true);
    void (async () => {
      try {
        await document.fonts.ready;
        if ((await vocabulary.print(action)) && action === "pdf") {
          setNotice("PDF 已保存。");
        }
      } catch (failure) {
        setError(toAppError(failure).message);
      } finally {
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
        {busy && <p role="status">正在准备打印内容…</p>}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
      </header>
      {!sheet && !error && <p role="status">正在排版生词表…</p>}
      {sheet && (
        <article className="print-paper" aria-label="A4 生词表">
          <h1>生词表</h1>
          <p>共 {sheet.rows.length.toLocaleString("zh-CN")} 个单词</p>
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
          <section className="print-notices" aria-label="词典授权说明">
            <h2>词典授权说明</h2>
            {sheet.notices.map((note, index) => (
              <p key={index}>{note}</p>
            ))}
          </section>
        </article>
      )}
    </main>
  );
}
