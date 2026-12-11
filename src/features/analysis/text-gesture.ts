import { useEffect } from "react";
import type { RefObject } from "react";
import { desktopCommand } from "../../shared/ipc";
import type { ScreenPoint } from "../reader/coordinates";

type Mode = "word" | "sentence";
export interface TextGesture {
  point: ScreenPoint;
  mode: Mode;
  clickedAt: number;
  arbitrationMs: number;
  current: () => boolean;
}

export function useTextGestures(
  root: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  inspect: (gesture: TextGesture) => void,
  dismiss?: () => void,
) {
  useEffect(() => {
    const element = root.current;
    if (!enabled || !element) return;
    let delay = 500;
    void desktopCommand<number>("word_double_click_ms").then(
      (milliseconds) => {
        delay = milliseconds;
      },
      () => {},
    );
    let ticket = 0;
    let pending: ReturnType<typeof setTimeout> | undefined;
    let start: ScreenPoint | undefined;
    let dragged = false;
    function cancel() {
      clearTimeout(pending);
      ticket++;
    }
    function stopReadingGesture() {
      cancel();
      dismiss?.();
    }
    function down(event: PointerEvent) {
      stopReadingGesture();
      start = { x: event.clientX, y: event.clientY };
      dragged = false;
    }
    function move(event: PointerEvent) {
      if (
        event.buttons &&
        start &&
        Math.hypot(start.x - event.clientX, start.y - event.clientY) > 5
      )
        dragged = true;
    }
    function dispatch(event: MouseEvent, mode: Mode) {
      const version = ticket;
      const clickedAt = performance.now();
      const point = { x: event.clientX, y: event.clientY };
      function send() {
        if (mode === "word" && window.getSelection()?.isCollapsed === false)
          return;
        inspect({
          point,
          mode,
          clickedAt,
          arbitrationMs: performance.now() - clickedAt,
          current: () => version === ticket,
        });
      }
      if (mode === "word") pending = setTimeout(send, delay);
      else send();
    }
    function single(event: MouseEvent) {
      cancel();
      if (
        event.button ||
        event.detail !== 1 ||
        dragged ||
        (start &&
          Math.hypot(start.x - event.clientX, start.y - event.clientY) > 5)
      )
        return;
      dispatch(event, "word");
    }
    function double(event: MouseEvent) {
      stopReadingGesture();
      if (!event.button && !dragged) dispatch(event, "sentence");
    }
    element.addEventListener("pointerdown", down);
    element.addEventListener("pointermove", move, { passive: true });
    element.addEventListener("pointercancel", stopReadingGesture);
    element.addEventListener("wheel", stopReadingGesture, { passive: true });
    element.addEventListener("scroll", stopReadingGesture, { passive: true });
    element.addEventListener("click", single);
    element.addEventListener("dblclick", double);
    return () => {
      cancel();
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointercancel", stopReadingGesture);
      element.removeEventListener("wheel", stopReadingGesture);
      element.removeEventListener("scroll", stopReadingGesture);
      element.removeEventListener("click", single);
      element.removeEventListener("dblclick", double);
    };
  }, [root, enabled, inspect, dismiss]);
}
