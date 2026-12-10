import type { PageViewport } from "pdfjs-dist";

export interface ScreenPoint {
  x: number;
  y: number;
}

type PageBounds = Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">;
type Viewport = Pick<
  PageViewport,
  "width" | "height" | "convertToViewportPoint" | "convertToPdfPoint"
>;

export function screenToPdf(
  point: ScreenPoint,
  bounds: PageBounds,
  viewport: Viewport,
): ScreenPoint {
  const [x = 0, y = 0] = viewport.convertToPdfPoint(
    ((point.x - bounds.left) * viewport.width) / bounds.width,
    ((point.y - bounds.top) * viewport.height) / bounds.height,
  );
  return { x, y };
}

export function pdfToScreen(
  point: ScreenPoint,
  bounds: PageBounds,
  viewport: Viewport,
): ScreenPoint {
  const [x = 0, y = 0] = viewport.convertToViewportPoint(point.x, point.y);
  return {
    x: bounds.left + (x * bounds.width) / viewport.width,
    y: bounds.top + (y * bounds.height) / viewport.height,
  };
}
