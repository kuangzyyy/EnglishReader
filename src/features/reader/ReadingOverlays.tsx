import { useRef } from "react";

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
