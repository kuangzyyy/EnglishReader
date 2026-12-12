import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { toAppError } from "../../shared/ipc";
import type {
  ReadingPosition,
  TranslationAnchor,
} from "../../shared/library-api";
import type { Box } from "../analysis/types";
import type { Viewer } from "./viewer";
import { kindLabels, readerTranslation } from "./reading-translation";
import type { BilingualPage, BilingualParagraph } from "./reading-translation";

export interface PageFocus extends ReadingPosition {
  id?: string;
  revision: number;
}

export interface ParallelTarget extends TranslationAnchor {
  kind: "sentence" | "paragraph";
  box: Box | null;
}

const placeholder = 620;

export function matchParagraph(
  page: BilingualPage,
  rect: DOMRect,
  project: Viewer["clientBox"],
) {
  const referenceY = rect.top + Math.min(150, rect.height * 0.28);
  const referenceX = rect.left + rect.width * 0.32;
  let nearest: { id: string; distance: number } | undefined;
  for (const paragraph of page.paragraphs) {
    for (const entry of paragraph.sentences.length
      ? paragraph.sentences
      : [paragraph]) {
      if (!entry.box) continue;
      const box = project(page.page, entry.box);
      if (!box) continue;
      const horizontal = Math.max(0, box[0] - referenceX, referenceX - box[2]);
      const vertical = Math.abs((box[1] + box[3]) / 2 - referenceY);
      const distance = vertical + horizontal * 0.32;
      if (!nearest || distance < nearest.distance)
        nearest = { id: entry.id, distance };
    }
  }
  return nearest?.id;
}

function Passage({
  item,
  page,
  selected,
  pick,
}: {
  item: BilingualParagraph;
  page: number;
  selected?: string | undefined;
  pick: (target: ParallelTarget) => void;
}) {
  const paragraph = () =>
    pick({ id: item.id, page, box: item.box, kind: "paragraph" });
  const heading = item.kind === "title" || item.kind === "heading";
  return (
    <section
      data-paragraph-id={item.id}
      data-current={selected === item.id || undefined}
      className={`parallel-passage parallel-${item.kind}`}
    >
      <button
        type="button"
        className="parallel-label"
        data-parallel-id={item.id}
        onClick={paragraph}
      >
        {kindLabels[item.kind]}
      </button>
      {item.preserved && (
        <p className="parallel-untranslated">
          {item.preserved} <small>原式</small>
        </p>
      )}
      <div className={heading ? "parallel-heading" : undefined}>
        {item.sentences.map((sentence) => (
          <button
            type="button"
            key={sentence.id}
            className="parallel-sentence"
            data-parallel-id={sentence.id}
            data-sentence-id={sentence.id}
            data-current={selected === sentence.id || undefined}
            aria-label={sentence.translation ?? sentence.text ?? "定位原文"}
            onClick={() =>
              pick({
                id: sentence.id,
                page,
                box: sentence.box,
                kind: "sentence",
              })
            }
          >
            {sentence.translation ?? (
              <>
                <span className="parallel-untranslated">{sentence.text}</span>{" "}
                <small>
                  {item.kind === "formula" ? "保留原式" : "本地译文不可用"}
                </small>
              </>
            )}
          </button>
        ))}
      </div>
    </section>
  );
}

function PageContent({
  page,
  load,
  onReady,
  selected,
  pick,
  recovery,
}: {
  page: number;
  load: (page: number) => Promise<BilingualPage>;
  onReady: (page: BilingualPage) => void;
  selected?: string | undefined;
  pick: (target: ParallelTarget) => void;
  recovery: string;
}) {
  const [packet, setPacket] = useState<BilingualPage>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void load(page).then(
      (next) => {
        if (active) setPacket(next);
      },
      (failure: unknown) => {
        if (active) setError(toAppError(failure).message);
      },
    );
    return () => {
      active = false;
    };
  }, [load, page]);
  useLayoutEffect(() => {
    if (packet) onReady(packet);
  }, [packet, onReady]);
  if (error)
    return (
      <p className="parallel-empty" role="status">
        {error} <a href={recovery}>查看翻译任务</a>
      </p>
    );
  if (!packet) return <p className="parallel-empty">正在读取本地译文…</p>;
  if (packet.scanned)
    return (
      <p className="parallel-empty">本页无文本层。原始图像可在 PDF 区查看。</p>
    );
  if (!packet.paragraphs.length)
    return (
      <p className="parallel-empty">本页没有起始译文。跨页句子在起始页显示。</p>
    );
  return (
    <>
      {packet.paragraphs.map((item) => (
        <Passage
          key={item.id}
          item={item}
          page={page}
          selected={selected}
          pick={pick}
        />
      ))}
      {packet.paragraphs.some(
        (item) =>
          item.kind !== "formula" &&
          item.sentences.some((sentence) => sentence.translation === null),
      ) && (
        <p className="parallel-empty">
          本页部分句子的译文不可用。<a href={recovery}>查看翻译任务</a>
        </p>
      )}
    </>
  );
}

export function BilingualPane({
  documentId,
  pages,
  focus,
  selected,
  font,
  synchronized,
  setFont,
  toggleSync,
  position,
  pick,
  report,
  intent,
  recovery,
  tabs,
  quote,
}: {
  documentId: number;
  pages: number;
  focus: PageFocus;
  selected: string | undefined;
  font: number;
  synchronized: boolean;
  setFont: (value: number) => void;
  toggleSync: (value: boolean) => void;
  position: (packet: BilingualPage) => string | undefined;
  pick: (target: ParallelTarget) => void;
  report: (anchor: ParallelTarget) => void;
  intent: () => void;
  recovery: string;
  tabs?: ReactNode;
  quote?: (() => void) | undefined;
}) {
  const list = useRef<HTMLDivElement>(null);
  const controlled = useRef(-1);
  const prepared = useRef(new Map<number, BilingualPage>());
  const heights = useRef(new Map<number, number>());
  const [visible, setVisible] = useState<ReadonlySet<number>>(new Set());
  const [ready, setReady] = useState(0);
  const [sizes, setSizes] = useState<ReadonlyMap<number, number>>(new Map());
  const pagesArray = useMemo(
    () => Array.from({ length: pages }, (_, index) => index + 1),
    [pages],
  );
  const load = useMemo(() => {
    const cache = new Map<number, Promise<BilingualPage>>();
    return (page: number) => {
      const prior = cache.get(page);
      if (prior) return prior;
      const request = readerTranslation.page(documentId, page);
      cache.set(page, request);
      void request.catch(() => {
        if (cache.get(page) === request) cache.delete(page);
      });
      if (cache.size > 18) cache.delete(cache.keys().next().value!);
      return request;
    };
  }, [documentId]);
  const onReady = useCallback((packet: BilingualPage) => {
    prepared.current.set(packet.page, packet);
    if (prepared.current.size > 18)
      prepared.current.delete(prepared.current.keys().next().value!);
    setReady((value) => value + 1);
  }, []);

  useEffect(() => {
    const root = list.current;
    if (!root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        setVisible((prior) => {
          const next = new Set(prior);
          for (const entry of entries) {
            const page = Number(
              (entry.target as HTMLElement).dataset.parallelPage,
            );
            if (entry.isIntersecting) next.add(page);
            else next.delete(page);
          }
          return next;
        });
      },
      { root, rootMargin: "680px 0px" },
    );
    for (const child of root.children) observer.observe(child);
    return () => observer.disconnect();
  }, [pagesArray]);

  useLayoutEffect(() => {
    const root = list.current;
    if (!root) return;
    const observer = new ResizeObserver((entries) => {
      let changed = false;
      for (const { target } of entries) {
        const page = Number(
          (target.parentElement as HTMLElement).dataset.parallelPage,
        );
        const height = Math.round(
          target.parentElement!.getBoundingClientRect().height,
        );
        if (height > 0 && heights.current.get(page) !== height) {
          heights.current.set(page, height);
          changed = true;
        }
      }
      if (changed) setSizes(new Map(heights.current));
    });
    for (const child of root.querySelectorAll(".parallel-page-content"))
      observer.observe(child);
    return () => observer.disconnect();
  }, [visible, focus.page]);

  useLayoutEffect(() => {
    const root = list.current;
    const page = root?.children[focus.page - 1] as HTMLElement | undefined;
    if (!root || !page || controlled.current === focus.revision) return;
    const packet = prepared.current.get(focus.page);
    const key = focus.id ?? (packet && focus.pdfY !== null && position(packet));
    const passage =
      key &&
      Array.from(page.querySelectorAll<HTMLElement>("[data-parallel-id]")).find(
        (node) => node.dataset.parallelId === key,
      );
    const target = passage || page;
    const delta =
      target.getBoundingClientRect().top -
      root.getBoundingClientRect().top -
      22;
    if (Math.abs(delta) > 5) root.scrollTop += delta;
    // Following the PDF remains active as translated page heights settle.
  }, [focus, ready, sizes, position]);

  useEffect(() => {
    const root = list.current;
    if (!root) return;
    let frame = 0;
    const scroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = root.getBoundingClientRect().top + 22;
        const nodes = root.querySelectorAll<HTMLElement>(
          "[data-parallel-id], .parallel-empty",
        );
        let nearest: HTMLElement | undefined;
        let distance = Infinity;
        for (const node of nodes) {
          const bounds = node.getBoundingClientRect();
          const gap = Math.max(bounds.top - top, top - bounds.bottom, 0);
          if (gap < distance) {
            nearest = node;
            distance = gap;
          }
        }
        const page = Number(
          nearest?.closest<HTMLElement>("[data-parallel-page]")?.dataset
            .parallelPage,
        );
        if (!nearest || page <= 0) return;
        const id = nearest.dataset.parallelId ?? "";
        const paragraphs = prepared.current.get(page)?.paragraphs;
        const paragraph = paragraphs?.find((entry) => entry.id === id);
        const sentence = paragraph
          ? undefined
          : paragraphs
              ?.flatMap((entry) => entry.sentences)
              .find((entry) => entry.id === id);
        report({
          page,
          id,
          kind: sentence ? "sentence" : "paragraph",
          box: sentence?.box ?? paragraph?.box ?? null,
        });
      });
    };
    root.addEventListener("scroll", scroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("scroll", scroll);
    };
  }, [report]);

  const blocks: ReactNode[] = pagesArray.map((page) => {
    const mounted = visible.has(page) || page === focus.page;
    return (
      <section
        className="parallel-page"
        key={page}
        data-parallel-page={page}
        style={mounted ? undefined : { height: sizes.get(page) ?? placeholder }}
      >
        {mounted && (
          <div className="parallel-page-content">
            <h3 className="parallel-page-number">第 {page} 页</h3>
            <PageContent
              page={page}
              load={load}
              onReady={onReady}
              selected={selected}
              pick={pick}
              recovery={recovery}
            />
          </div>
        )}
      </section>
    );
  });
  return (
    <aside className="reading-pane parallel-pane" aria-label="中英对照译文">
      {tabs}
      <header className="reading-pane-heading">
        <h2>中文译文</h2>
        <label className="parallel-sync">
          <input
            type="checkbox"
            checked={synchronized}
            onChange={(event) => toggleSync(event.target.checked)}
          />
          同步滚动
        </label>
        <label className="parallel-font">
          字号
          <select
            className="field"
            aria-label="中文字号"
            value={font}
            onChange={(event) => setFont(Number(event.target.value))}
          >
            {[13, 15, 17, 19, 22, 25, 28].map((size) => (
              <option key={size}>{size}</option>
            ))}
          </select>
        </label>
      </header>
      {quote && (
        <button className="button parallel-quote" type="button" onClick={quote}>
          向 AI 提问
        </button>
      )}
      <div
        ref={list}
        className="parallel-scroll"
        tabIndex={0}
        aria-label="中文译文阅读区域"
        style={{ fontSize: font }}
        onPointerDown={takeControl}
        onWheel={takeControl}
        onKeyDown={takeControl}
      >
        {blocks}
      </div>
    </aside>
  );

  function takeControl() {
    controlled.current = focus.revision;
    intent();
  }
}
