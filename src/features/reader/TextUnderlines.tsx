import { useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import type { Region } from "../analysis/types";
import type { Viewer } from "./viewer";

function wavePath(length: number, height: number) {
  const cycles = Math.max(1, Math.round(length / 10));
  const half = length / cycles / 2;
  const bend = Math.min(1.1, Math.max(0.5, height * 0.074));
  const wave = `c ${half / 3} ${-bend} ${(2 * half) / 3} ${-bend} ${half} 0 s ${(2 * half) / 3} ${bend} ${half} 0 `;
  return `M 0 0.45 ${wave.repeat(cycles)}`;
}

export function TextUnderlines({
  mark,
  regions,
  scroll,
  viewer,
}: {
  mark: "word" | "sentence";
  regions: Region[];
  scroll: RefObject<HTMLDivElement | null>;
  viewer: RefObject<Viewer | null>;
}) {
  const svg = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const root = svg.current;
    const surface = scroll.current;
    if (!root || !surface) return;
    let frame = 0;
    const paint = () => {
      const bounds = root.getBoundingClientRect();
      regions.forEach((region, index) => {
        const path = root.children[index]!;
        const line = viewer.current?.clientUnderline(region.page, region.box);
        if (!line || line.length < 1) {
          path.removeAttribute("d");
          return;
        }
        const x = line.x - bounds.left;
        const y = line.y - bounds.top;
        path.setAttribute(
          "transform",
          `translate(${x} ${y}) rotate(${line.angle})`,
        );
        path.setAttribute("d", wavePath(line.length, line.height));
      });
    };
    const refresh = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    };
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
    paint();
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      mutation.disconnect();
      surface.removeEventListener("scroll", refresh);
    };
  }, [regions, scroll, viewer]);
  return (
    <svg
      ref={svg}
      className="pdf-text-underline"
      data-mark={mark}
      aria-hidden="true"
    >
      {regions.map((region, index) => (
        <path key={`${region.page}-${index}`} data-mark-page={region.page} />
      ))}
    </svg>
  );
}
