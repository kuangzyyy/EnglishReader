import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import type { Viewer } from "../reader/viewer";
import type { ScreenPoint } from "../reader/coordinates";
import { desktopCommand, toAppError } from "../../shared/ipc";
import { analysisApi } from "./api";
import {
  describe,
  indexPage,
  liveTextAt,
  paragraphRange,
  resolveIndexedText,
} from "./lookup";
import { regionsFor } from "./geometry";
import type { PageIndex, Region } from "./types";
import { useAnalysisStatus } from "./status";

type Mode = "word" | "sentence" | "paragraph" | "order";
type Description = ReturnType<typeof describe>;
type Selection = {
  type: "word" | "sentence" | "paragraph";
  item: Description;
  elapsed?: number;
  sample?: number;
};
type Mark = Region & { key: string; label?: number; uncertain?: boolean };
const labels: Record<Mode, string> = {
  word: "单词",
  sentence: "句子",
  paragraph: "段落",
  order: "阅读顺序",
};

export function DebugPanel({
  id,
  page,
  viewer,
  scroll,
  scale,
  rotation,
}: {
  id: number;
  page: number;
  viewer: RefObject<Viewer | null>;
  scroll: RefObject<HTMLDivElement | null>;
  scale: number;
  rotation: number;
}) {
  const job = useAnalysisStatus(id);
  const revision = job?.indexed ?? 0;
  const [packet, setPacket] = useState<PageIndex>();
  const [mode, setMode] = useState<Mode>("word");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [lookup, setLookup] = useState("");
  const [message, setMessage] = useState("");
  const overlay = useRef<HTMLDivElement>(null);
  const hitCount = useRef(0);

  useEffect(() => {
    let current = true;
    void analysisApi.page(id, page).then(
      (data) => {
        if (current) setPacket(data);
      },
      (error: unknown) => {
        if (current) setMessage(toAppError(error).message);
      },
    );
    return () => {
      current = false;
    };
  }, [id, page, revision]);

  const visible = packet?.page === page ? packet : undefined;
  const index = useMemo(
    () => (visible ? indexPage(visible, page) : null),
    [visible, page],
  );

  useEffect(() => {
    const root = scroll.current;
    if (!root || !index) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    let start: ScreenPoint | undefined;
    function cancel() {
      generation++;
      clearTimeout(timer);
    }
    async function inspect(
      point: ScreenPoint,
      kind: "word" | "sentence",
      request: number,
    ) {
      const started = performance.now();
      const current = viewer.current;
      const under = current?.pointAt(point);
      if (!current || !under) {
        if (request === generation) setSelection(null);
        return;
      }
      const targetIndex =
        under.page === page
          ? index
          : indexPage(await analysisApi.page(id, under.page), under.page);
      if (!targetIndex || request !== generation) return;
      const raw = targetIndex.pages.get(under.page);
      const layer = current.textLayerFor(under.page);
      const live = raw && layer ? liveTextAt(layer, raw, point) : undefined;
      const hit = targetIndex.at(under.pdf, live);
      const range =
        kind === "word"
          ? hit?.word
          : hit?.paragraph.sentences.find(
              (sentence) => sentence.id === hit.word.sentenceId,
            );
      setSelection(
        hit && range
          ? {
              type: kind,
              item: describe(hit.paragraph, range, targetIndex.pages),
              elapsed: Math.round((performance.now() - started) * 1000) / 1000,
              sample: ++hitCount.current,
            }
          : null,
      );
    }
    function down(event: PointerEvent) {
      cancel();
      start = { x: event.clientX, y: event.clientY };
    }
    function debounced(event: MouseEvent) {
      cancel();
      if (
        event.button ||
        event.detail > 1 ||
        (start &&
          Math.hypot(start.x - event.clientX, start.y - event.clientY) > 5)
      )
        return;
      const point = { x: event.clientX, y: event.clientY };
      const request = generation;
      timer = setTimeout(() => {
        if (window.getSelection()?.isCollapsed !== false)
          void inspect(point, "word", request).catch((error: unknown) =>
            setMessage(toAppError(error).message),
          );
      }, 275);
    }
    function double(event: MouseEvent) {
      cancel();
      if (event.button) return;
      void inspect(
        { x: event.clientX, y: event.clientY },
        "sentence",
        generation,
      ).catch((error: unknown) => setMessage(toAppError(error).message));
    }
    root.addEventListener("pointerdown", down);
    root.addEventListener("click", debounced);
    root.addEventListener("dblclick", double);
    return () => {
      cancel();
      root.removeEventListener("pointerdown", down);
      root.removeEventListener("click", debounced);
      root.removeEventListener("dblclick", double);
    };
  }, [id, index, page, scroll, viewer]);

  const marks = useMemo(() => {
    if (!visible || !index) return [];
    const result: Mark[] = [];
    let ordinal = 0;
    for (const paragraph of visible.paragraphs) {
      const ranges =
        mode === "word"
          ? paragraph.words
          : mode === "sentence"
            ? paragraph.sentences
            : [paragraphRange(paragraph)];
      for (const range of ranges) {
        if (range.pageFrom > page || range.pageTo < page) continue;
        for (const [serial, region] of regionsFor(paragraph, range, index.pages)
          .filter((region) => region.page === page)
          .entries()) {
          result.push({
            ...region,
            key: `${range.id}-${serial}`,
            uncertain:
              (mode === "paragraph" || mode === "order") &&
              paragraph.notes.length > 0,
            ...(mode === "order" ? { label: ++ordinal } : {}),
          });
        }
      }
    }
    selection?.item.regions.forEach((region, index) =>
      result.push({ ...region, key: `selected-${index}` }),
    );
    return result;
  }, [visible, index, page, mode, selection]);

  useEffect(() => {
    const surface = overlay.current;
    const scroller = scroll.current;
    if (!surface || !scroller) return;
    let frame = 0;
    function position() {
      if (!surface) return;
      const root = surface.getBoundingClientRect();
      for (const [key, mark] of marks.entries()) {
        const node = surface.children[key] as HTMLElement | undefined;
        const box = viewer.current?.clientBox(mark.page, mark.box);
        if (!node) continue;
        node.hidden = !box;
        if (!box) continue;
        node.style.left = `${box[0] - root.left}px`;
        node.style.top = `${box[1] - root.top}px`;
        node.style.width = `${box[2] - box[0]}px`;
        node.style.height = `${box[3] - box[1]}px`;
      }
    }
    function refresh() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(position);
    }
    refresh();
    const observer = new ResizeObserver(refresh);
    observer.observe(scroller);
    scroller.addEventListener("scroll", refresh, { passive: true });
    const mutation = new MutationObserver(refresh);
    mutation.observe(scroller.firstElementChild ?? scroller, {
      childList: true,
      subtree: true,
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      mutation.disconnect();
      scroller.removeEventListener("scroll", refresh);
    };
  }, [marks, rotation, scale, scroll, viewer]);

  async function locate() {
    setMessage("");
    try {
      const key = lookup.trim();
      const target = resolveIndexedText(await analysisApi.target(id, key), key);
      if (target) {
        setSelection({ type: target.type, item: target.item });
        const first = target.item.regions[0];
        await viewer.current?.locate({
          page: first?.page ?? target.item.pageFrom,
          pdfX: first?.box[0] ?? null,
          pdfY: first?.box[3] ?? null,
        });
        return;
      }
      setMessage("找不到这个索引 ID。");
    } catch {
      setMessage("找不到这个索引 ID。");
    }
  }

  async function save() {
    try {
      if (await desktopCommand<boolean>("export_analysis", { id }))
        setMessage("已导出 JSON。");
    } catch (error) {
      setMessage(toAppError(error).message);
    }
  }

  const currentRaw = visible?.raw.find((raw) => raw.page === page);
  const notes = [
    ...new Set([
      ...(currentRaw?.notes ?? []),
      ...(visible?.paragraphs.flatMap((p) => p.notes) ?? []),
    ]),
  ];
  const noteText: Record<string, string> = {
    "geometry-unmeasured": "部分原始项缺少可测量字形",
    "layout-uncertain": "有低置信度版面区域",
    "hyphen-uncertain": "换行连字符存在歧义，保留原样",
  };

  return (
    <>
      <div
        ref={overlay}
        className={`analysis-overlay analysis-${mode}`}
        aria-hidden="true"
      >
        {marks.map((mark) => (
          <span
            key={mark.key}
            className={
              mark.key.startsWith("selected")
                ? "analysis-selection"
                : mark.uncertain
                  ? "analysis-uncertain"
                  : undefined
            }
          >
            {mark.label}
          </span>
        ))}
      </div>
      <aside className="analysis-panel panel" aria-label="文本解析调试">
        <header className="analysis-controls">
          <h2>解析调试</h2>
          <span>第 {page} 页</span>
          <div className="segmented" role="group" aria-label="坐标框类型">
            {(Object.keys(labels) as Mode[]).map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={mode === choice}
                onClick={() => setMode(choice)}
              >
                {labels[choice]}
              </button>
            ))}
          </div>
        </header>
        <p>
          {selection ? (
            <>
              <strong>{labels[selection.type]}</strong>{" "}
              <span data-analysis-hit={selection.type}>
                {selection.item.text}
              </span>
              <code data-analysis-id={selection.item.id}>
                {selection.item.id}
              </code>
              {selection.elapsed !== undefined && (
                <small
                  data-hit-ms={selection.elapsed}
                  data-hit-sample={selection.sample}
                >
                  命中查询 {selection.elapsed.toFixed(2)} ms
                </small>
              )}
            </>
          ) : (
            <span data-analysis-hit="none">点击文字查看命中。</span>
          )}
        </p>
        {notes.length > 0 && (
          <p className="analysis-warning">
            {notes.map((note) => noteText[note] ?? note).join(" · ")}
          </p>
        )}
        {currentRaw?.items.every((item) => !item.text.trim()) && (
          <p>本页没有可索引的文本层。</p>
        )}
        <div className="analysis-inspect">
          <details>
            <summary>原始与规范化文本</summary>
            <label>
              原始文本
              <textarea
                readOnly
                value={
                  currentRaw?.items
                    .map((item) => item.text + (item.eol ? "\n" : ""))
                    .join("") ?? ""
                }
              />
            </label>
            <label>
              规范化文本
              <textarea
                readOnly
                value={
                  visible?.paragraphs.map((p) => p.text).join("\n\n") ?? ""
                }
              />
            </label>
          </details>
          <form
            className="analysis-locate"
            onSubmit={(event) => {
              event.preventDefault();
              void locate();
            }}
          >
            <input
              className="field"
              placeholder="输入索引 ID"
              aria-label="索引 ID"
              value={lookup}
              onChange={(event) => setLookup(event.target.value)}
            />
            <button className="button" disabled={!lookup.trim()}>
              定位
            </button>
          </form>
          <button
            className="button"
            disabled={job?.status !== "ready" && job?.status !== "scan"}
            onClick={() => void save()}
          >
            导出 JSON
          </button>
        </div>
        {message && <p role="status">{message}</p>}
      </aside>
    </>
  );
}
