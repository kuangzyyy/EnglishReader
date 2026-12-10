import { expect, it } from "vitest";
import { pdfToScreen, screenToPdf } from "./coordinates";

it("round-trips PDF coordinates after rotation, CSS zoom and a scroll offset", () => {
  const viewport = {
    width: 792,
    height: 612,
    convertToPdfPoint: (x: number, y: number) => [y, x],
    convertToViewportPoint: (x: number, y: number) => [y, x],
  };
  const bounds = { left: 201, top: -85, width: 1188, height: 918 };
  const pdfPoint = { x: 112, y: 579 };
  const screen = pdfToScreen(pdfPoint, bounds, viewport);
  expect(screen).toEqual({ x: 1069.5, y: 83 });
  expect(screenToPdf(screen, bounds, viewport)).toEqual(pdfPoint);
});
