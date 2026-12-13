import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Demo } from "./preferences";

const steps = [
  ["欢迎使用 EnglishReader", "用本地词典、缓存译文和 AI 伴读阅读英文 PDF。"],
  ["打开演示文档", "打开示例文档，体验 EnglishReader 的核心功能。"],
  ["单击查词", "单击诗歌第一行的 arrow，即可查看中文释义。"],
  ["单词发音", "点击英式或美式发音按钮。若弹窗已关闭，请先单击 arrow。"],
  ["双击查句", "双击第一行的英文单词，查看已保存的中文译文。"],
  ["中英对照", "在阅读工具栏切换至「中英对照」，同时阅读英文原文与中文译文。"],
  ["AI 伴读", "打开 AI 伴读面板，可以随时提出自己的问题。"],
  ["引用原文", "拖选诗歌的一段文字，再点击「向 AI 提问」将原文加入输入区域。"],
  ["三种引用模式", "可以不引用文档、引用选中内容，或引用全文。"],
  ["收藏单词", "单击 arrow，随后点亮星标。已收藏时可以取消后再次点亮。"],
  ["打开生词本", "进入生词本查看刚才收藏的词。阅读器内可先返回书架。"],
  ["查看生词本", "在这里查看、搜索和导出收藏的单词。"],
  ["API 设置", "配置自己的 AI 服务即可翻译其他 PDF 和提问，也可稍后配置。"],
  ["导入 PDF", "导入自己的英文 PDF，完成全文翻译后即可开始阅读。"],
  ["完成引导", "现在可以开始自由阅读。"],
] as const;

type Box = { x: number; y: number; w: number; h: number };

function visible(selector: string) {
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
    (node) => {
      const rect = node.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        rect.right > 0 &&
        rect.bottom > 0 &&
        rect.left < innerWidth &&
        rect.top < innerHeight
      );
    },
  );
}

function poemWord() {
  const span = [
    ...document.querySelectorAll<HTMLElement>(
      '.pdfViewer .textLayer span[role="presentation"]',
    ),
  ].find((item) => item.textContent?.includes("I shot an arrow"));
  const text = span?.firstChild;
  const start = text?.textContent?.indexOf("arrow") ?? -1;
  if (!text || start < 0 || text.nodeType !== Node.TEXT_NODE) return undefined;
  const viewport = span.closest(".pdf-scroll")?.getBoundingClientRect();
  const line = span.getBoundingClientRect();
  if (viewport && (line.top < viewport.top || line.bottom > viewport.bottom))
    span.scrollIntoView({ block: "nearest", inline: "nearest" });
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, start + "arrow".length);
  return range.getBoundingClientRect();
}

function target(step: number, demoId?: number | null) {
  const word = () =>
    poemWord() ?? visible('[aria-label="阅读区域"]')?.getBoundingClientRect();
  const rect = (selector: string) => visible(selector)?.getBoundingClientRect();
  switch (step) {
    case 2:
      return demoId ? rect(`a.book-open[href="#reader/${demoId}"]`) : undefined;
    case 3:
      return word();
    case 4:
      return rect(".dictionary-popover .definition-voices") ?? word();
    case 5:
      return word();
    case 6:
      return rect('[aria-label="译文显示方式"]');
    case 7:
      return rect('button[aria-label="AI 伴读"]');
    case 8:
      return rect(".quote-selection button") ?? rect('[aria-label="阅读区域"]');
    case 9:
      return rect('[data-tour="reference-mode"]');
    case 10:
      return rect(".dictionary-popover .favorite-control") ?? word();
    case 11:
      return rect('a[href="#vocabulary"]') ?? rect('a[href="#library"]');
    case 12:
      return rect(".vocabulary-toolbar");
    case 13:
      return (
        rect('[aria-labelledby="service-title"]') ?? rect('a[href="#settings"]')
      );
    case 14:
      return rect('[data-tour="import"]');
    default:
      return undefined;
  }
}

function box(rect?: DOMRect): Box | null {
  if (
    !rect ||
    rect.right <= 0 ||
    rect.left >= innerWidth ||
    rect.bottom <= 0 ||
    rect.top >= innerHeight
  )
    return null;
  const x = Math.max(4, rect.left - 6);
  const y = Math.max(4, rect.top - 6);
  return {
    x,
    y,
    w: Math.max(2, Math.min(innerWidth - 4, rect.right + 6) - x),
    h: Math.max(2, Math.min(innerHeight - 4, rect.bottom + 6) - y),
  };
}

export function Spotlight({
  step,
  demo,
  error,
  advance,
}: {
  step: number;
  demo?: Demo | undefined;
  error: string;
  advance: (step: number) => void;
}) {
  const card = useRef<HTMLElement>(null);
  const [position, setPosition] = useState<{
    hole: Box | null;
    left: number;
    top: number;
  }>();
  const previous = useRef(0);
  const hasAction = [2, 3, 4, 5, 6, 7, 8, 10, 11].includes(step);

  useLayoutEffect(() => {
    if (!step) return;
    let done = false;
    function next() {
      if (done) return;
      done = true;
      advance(step + 1);
    }
    function measure() {
      const hole = box(target(step, demo?.id));
      const w = Math.min(352, innerWidth - 24);
      const h = card.current?.offsetHeight ?? 180;
      const left = Math.min(
        innerWidth - w - 12,
        Math.max(12, hole?.x ?? (innerWidth - w) / 2),
      );
      const below = hole ? hole.y + hole.h + 11 : (innerHeight - h) / 2;
      const top = Math.min(
        innerHeight - h - 12,
        Math.max(
          12,
          hole && below + h + 12 > innerHeight ? hole.y - h - 10 : below,
        ),
      );
      setPosition((before) => {
        const updated = { hole, left, top };
        return JSON.stringify(before) === JSON.stringify(updated)
          ? before
          : updated;
      });
      const route = location.hash;
      const lookup = Boolean(
        visible(
          ".dictionary-popover[data-occurrence][data-query-ms] .definition-entry",
        ),
      );
      const reached =
        (step === 2 && demo?.ready && route === `#reader/${demo.id}`) ||
        (step === 3 && lookup) ||
        (step === 4 && visible(".dictionary-popover [data-audio-ms]")) ||
        (step === 5 &&
          visible(".sentence-panel [data-sentence-translation]")) ||
        (step === 6 && visible('[aria-label="中英对照译文"]')) ||
        (step === 7 && visible('aside[aria-label="AI 伴读"]')) ||
        (step === 11 && route === "#vocabulary");
      if (reached) next();
    }
    const quote = () => {
      if (step === 8) next();
    };
    const favorite = () => {
      if (step === 10) next();
    };
    function keyboard(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        advance(0);
      } else if (["Enter", " "].includes(event.key)) {
        const node = event.target;
        const hole = box(target(step, demo?.id));
        if (node instanceof HTMLElement && !card.current?.contains(node)) {
          const rect = node.getBoundingClientRect();
          if (
            (!hasAction && step !== 13 && step !== 14) ||
            !hole ||
            rect.right <= hole.x ||
            rect.left >= hole.x + hole.w ||
            rect.top >= hole.y + hole.h ||
            rect.bottom <= hole.y
          ) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        }
      }
    }
    const timer = window.setInterval(measure, 75);
    window.addEventListener("tour-quote", quote);
    window.addEventListener("tour-favorite", favorite);
    window.addEventListener("keydown", keyboard, true);
    if (previous.current !== step) {
      previous.current = step;
      card.current?.focus({ preventScroll: true });
    }
    measure();
    return () => {
      clearInterval(timer);
      window.removeEventListener("tour-quote", quote);
      window.removeEventListener("tour-favorite", favorite);
      window.removeEventListener("keydown", keyboard, true);
    };
  }, [advance, demo?.id, demo?.ready, hasAction, step]);
  if (!step) return null;
  const [title, description] = steps[step - 1]!;
  const hole = position?.hole;
  return createPortal(
    <div className="tour-layer">
      {hole ? (
        <>
          <div
            className="tour-shade"
            style={{ top: 0, left: 0, right: 0, height: hole.y }}
          />
          <div
            className="tour-shade"
            style={{ top: hole.y, left: 0, width: hole.x, height: hole.h }}
          />
          <div
            className="tour-shade"
            style={{
              top: hole.y,
              left: hole.x + hole.w,
              right: 0,
              height: hole.h,
            }}
          />
          <div
            className="tour-shade"
            style={{ top: hole.y + hole.h, left: 0, right: 0, bottom: 0 }}
          />
          <div
            className="tour-outline"
            style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h }}
          />
        </>
      ) : (
        <div className="tour-shade inset-0" />
      )}
      <section
        className="tour-card panel"
        ref={card}
        tabIndex={-1}
        aria-label="新手引导"
        role="dialog"
        aria-modal="false"
        style={
          position
            ? { left: position.left, top: position.top }
            : { top: 12, left: 12 }
        }
      >
        <div className="flex items-center justify-between gap-2">
          <strong>{title}</strong>
          <span className="text-sm text-muted">
            {step} / {steps.length}
          </span>
        </div>
        <p>{description}</p>
        {step === 2 && !demo?.ready && (
          <p role="status">{error || "正在准备演示文档…"}</p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            className="button"
            disabled={step === 1}
            onClick={() => advance(step - 1)}
          >
            上一步
          </button>
          <button className="button" onClick={() => advance(0)}>
            退出引导
          </button>
          {hasAction ? (
            <button className="button" onClick={() => advance(step + 1)}>
              跳过此步
            </button>
          ) : (
            <button
              className="button button-primary"
              onClick={() => advance(step === 15 ? 0 : step + 1)}
            >
              {step === 15 ? "完成" : "下一步"}
            </button>
          )}
        </div>
      </section>
    </div>,
    document.body,
  );
}
