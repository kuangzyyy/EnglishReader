import { MessageSquarePlus } from "lucide-react";
import { useEffect, useState } from "react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";
import type { ScreenPoint } from "../reader/coordinates";
import type { Viewer } from "../reader/viewer";
import type { Citation } from "./api";

type Quote = {
  citation: Citation;
  point: ScreenPoint;
  x: number;
  y: number;
  menu: boolean;
};

function textLayer(node: Node, root: HTMLElement) {
  const element = node instanceof Element ? node : node.parentElement;
  const layer = element?.closest(".textLayer");
  return layer && root.contains(layer) ? layer : null;
}

function capture(
  surface: HTMLElement,
  viewer: Viewer,
  title: string,
  menu?: ScreenPoint,
): Quote | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1)
    return null;
  const range = selection.getRangeAt(0);
  const first = textLayer(range.startContainer, surface)?.closest<HTMLElement>(
    ".page",
  );
  const last = textLayer(range.endContainer, surface)?.closest<HTMLElement>(
    ".page",
  );
  const pageFrom = Number(first?.dataset.pageNumber);
  const pageTo = Number(last?.dataset.pageNumber);
  const text = selection.toString();
  if (!pageFrom || !pageTo || !text.trim()) return null;
  const rects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width && rect.height,
  );
  const start = rects[0];
  if (!start) return null;
  const point = {
    x: start.left + Math.min(start.width / 2, 5),
    y: (start.top + start.bottom) / 2,
  };
  const pdf = viewer.pdfAt(pageFrom, point);
  const viewport = surface.getBoundingClientRect();
  const lastVisible =
    rects
      .filter(
        (rect) => rect.top < viewport.bottom && rect.bottom > viewport.top,
      )
      .at(-1) ?? start;
  const right = menu?.x ?? lastVisible.right;
  const top = menu?.y ?? lastVisible.bottom + 7;
  return {
    citation: {
      text,
      pageFrom,
      pageTo,
      pdfX: pdf?.x ?? null,
      pdfY: pdf?.y ?? null,
      documentTitle: title,
      context: null,
      translation: null,
    },
    point,
    x: Math.max(8, Math.min(innerWidth - 140, right)),
    y: Math.max(8, Math.min(innerHeight - 45, top)),
    menu: Boolean(menu),
  };
}

export function QuoteSelection({
  root,
  viewer,
  title,
  onQuote,
}: {
  root: RefObject<HTMLDivElement | null>;
  viewer: RefObject<Viewer | null>;
  title: string;
  onQuote: (citation: Citation, point: ScreenPoint) => void;
}) {
  const [quote, setQuote] = useState<Quote | null>(null);
  useEffect(() => {
    const surface = root.current;
    if (!surface) return;
    let start: ScreenPoint | null = null;
    let rightSelection: Quote | null = null;
    let frame = 0;
    function close() {
      setQuote(null);
    }
    function down(event: PointerEvent) {
      if (event.button === 2 && surface && viewer.current) {
        rightSelection = capture(surface, viewer.current, title, {
          x: event.clientX,
          y: event.clientY,
        });
        if (rightSelection) {
          event.preventDefault();
          setQuote(rightSelection);
        }
        return;
      }
      if (event.button !== 0) return;
      start = { x: event.clientX, y: event.clientY };
      close();
    }
    function pick(point?: ScreenPoint) {
      const reader = viewer.current;
      if (!surface || !reader) return;
      setQuote(capture(surface, reader, title, point));
    }
    function up(event: PointerEvent) {
      if (!start || event.button !== 0) return;
      const dragged =
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5;
      start = null;
      if (dragged) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => pick());
      }
    }
    function contextMenu(event: MouseEvent) {
      const reader = viewer.current;
      if (!surface || !reader) return;
      const value =
        capture(surface, reader, title, {
          x: event.clientX,
          y: event.clientY,
        }) ?? rightSelection;
      rightSelection = null;
      if (value) {
        event.preventDefault();
        setQuote(value);
      }
    }
    function keys(event: KeyboardEvent) {
      if (event.key === "Escape") close();
      if (
        event.shiftKey &&
        ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
      )
        pick();
    }
    function changed() {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) close();
    }
    surface.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    surface.addEventListener("contextmenu", contextMenu);
    surface.addEventListener("scroll", close, { passive: true });
    window.addEventListener("keyup", keys);
    window.document.addEventListener("selectionchange", changed);
    return () => {
      cancelAnimationFrame(frame);
      surface.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      surface.removeEventListener("contextmenu", contextMenu);
      surface.removeEventListener("scroll", close);
      window.removeEventListener("keyup", keys);
      window.document.removeEventListener("selectionchange", changed);
    };
  }, [root, title, viewer]);
  if (!quote) return null;
  return createPortal(
    <div
      className="quote-selection panel"
      style={{ left: quote.x, top: quote.y }}
      role={quote.menu ? "menu" : undefined}
      aria-label="引用选中文字"
    >
      <button
        type="button"
        className="button"
        role={quote.menu ? "menuitem" : undefined}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          onQuote(quote.citation, quote.point);
          setQuote(null);
        }}
      >
        <MessageSquarePlus size={16} />向 AI 提问
      </button>
    </div>,
    document.body,
  );
}
