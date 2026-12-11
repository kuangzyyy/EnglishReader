import { useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import type { Region } from "../analysis/types";
import type { Viewer } from "./viewer";

export function SentenceHighlight({
  viewer,
  scroll,
  regions,
}: {
  viewer: RefObject<Viewer | null>;
  scroll: RefObject<HTMLDivElement | null>;
  regions: Region[];
}) {
  const marks = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = marks.current;
    const surface = scroll.current;
    if (!root || !surface) return;
    let frame = 0;
    function paint() {
      if (!root) return;
      const bounds = root.getBoundingClientRect();
      regions.forEach((region, index) => {
        const mark = root.children[index] as HTMLElement;
        const box = viewer.current?.clientBox(region.page, region.box);
        mark.hidden = !box;
        if (box) {
          mark.style.left = `${box[0] - bounds.left}px`;
          mark.style.top = `${box[1] - bounds.top}px`;
          mark.style.width = `${box[2] - box[0]}px`;
          mark.style.height = `${box[3] - box[1]}px`;
        }
      });
    }
    function refresh() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    }
    const size = new ResizeObserver(refresh);
    size.observe(surface);
    const mutation = new MutationObserver(refresh);
    if (surface.firstElementChild)
      mutation.observe(surface.firstElementChild, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["style", "data-main-rotation"],
      });
    surface.addEventListener("scroll", refresh, { passive: true });
    refresh();
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      mutation.disconnect();
      surface.removeEventListener("scroll", refresh);
    };
  }, [regions, scroll, viewer]);
  return (
    <div ref={marks} className="sentence-highlight" aria-hidden="true">
      {regions.map((region, n) => (
        <span
          key={`${region.page}-${n}`}
          data-highlight-page={region.page}
          hidden
        />
      ))}
    </div>
  );
}

export function ReadingDivider({
  width,
  resize,
}: {
  width: number;
  resize: (width: number) => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  return (
    <div
      className="reading-divider"
      role="separator"
      aria-label="调整右侧阅读区宽度"
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={270}
      aria-valuemax={1000}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        drag.current = { x: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (drag.current)
          resize(
            Math.round(drag.current.width + drag.current.x - event.clientX),
          );
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          resize(width + (event.key === "ArrowLeft" ? 20 : -20));
        }
      }}
    />
  );
}
